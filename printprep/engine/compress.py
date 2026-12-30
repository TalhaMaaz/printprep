"""Compression: always the LAST step. Pure Python dependencies only.

1. Each image is downsampled to the target DPI (judged by how big it is
   actually printed) and re-encoded: colour/gray -> JPEG (Pillow, then
   MozJPEG's lossless optimiser), pure black & white -> CCITT G4.
   A new encoding is only kept if it is smaller.
2. pikepdf (qpdf) cleanup: object streams, unused resources.
If the result is not smaller than the input, the input is kept.
"""

from __future__ import annotations

import io
import os
import shutil
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

import cv2
import mozjpeg_lossless_optimization as mozopt
import numpy as np
import pikepdf
import pymupdf as fitz
from PIL import Image
from pikepdf import Dictionary, Name

from .source import extract_image


@dataclass(frozen=True)
class Preset:
    name: str
    dpi: int
    quality: int


PRESETS = {
    "small": Preset("small", 150, 60),
    "balanced": Preset("balanced", 200, 75),
    "high": Preset("high", 300, 88),
}


@dataclass
class CompressReport:
    preset: str
    dpi: int
    before: int
    after: int
    images_total: int = 0
    images_rewritten: int = 0
    notes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return self.__dict__.copy()


class Cancelled(Exception):
    pass


def _image_ppi(doc: fitz.Document) -> dict[int, float]:
    """Max effective ppi of each image xref, as printed on the page."""
    out: dict[int, float] = {}
    for page in doc:
        for im in page.get_image_info(xrefs=True):
            x = im.get("xref")
            if not x:
                continue
            bb = fitz.Rect(im["bbox"])
            long_pt = max(bb.width, bb.height)
            if long_pt <= 0:
                continue
            ppi = max(im["width"], im["height"]) / (long_pt / 72.0)
            out[x] = max(out.get(x, 0.0), ppi)
    return out


def _encode_jpeg(arr: np.ndarray, quality: int) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(arr).save(buf, "JPEG", quality=quality, optimize=True)
    try:
        return mozopt.optimize(buf.getvalue())
    except Exception:
        return buf.getvalue()


def _encode_g4(arr: np.ndarray) -> bytes:
    """Raw CCITT Group 4 data from a {0,255} image (single TIFF strip)."""
    buf = io.BytesIO()
    Image.fromarray(arr).convert("1").save(buf, "TIFF", compression="group4", strip_size=2**30)
    t = Image.open(io.BytesIO(buf.getvalue()))
    offs, counts = t.tag_v2[273], t.tag_v2[279]
    if len(offs) != 1:
        raise ValueError("multi-strip TIFF")
    return buf.getvalue()[offs[0]: offs[0] + counts[0]]


def _is_bilevel(a: np.ndarray) -> bool:
    return a.ndim == 2 and not np.any((a != 0) & (a != 255))


def _rewrite_images(doc: fitz.Document, pdf: pikepdf.Pdf, preset: Preset, dpi: int,
                    report: CompressReport, progress, cancel) -> None:
    ppis = _image_ppi(doc)
    report.images_total = len(ppis)
    for k, (xref, ppi) in enumerate(ppis.items()):
        if cancel is not None and cancel.is_set():
            raise Cancelled()
        if progress:
            progress("compress", k + 1, len(ppis))
        obj = pdf.get_object((xref, 0))
        if not isinstance(obj, pikepdf.Stream) or obj.get("/ImageMask", False):
            continue
        filt = obj.get("/Filter")
        filt_names = [str(f) for f in filt] if isinstance(filt, pikepdf.Array) else ([str(filt)] if filt else [])
        try:
            old_size = len(obj.read_raw_bytes())
            arr = extract_image(doc, xref)
        except Exception as e:  # undecodable -> leave untouched
            report.notes.append(f"image {xref}: skipped ({e.__class__.__name__})")
            continue
        h, w = arr.shape[:2]
        if min(h, w) < 16:
            continue
        scale = 1.0 if ppi <= dpi * 1.05 else dpi / ppi
        bilevel = _is_bilevel(arr)

        if scale < 1:
            arr = cv2.resize(arr, (max(1, round(w * scale)), max(1, round(h * scale))), interpolation=cv2.INTER_AREA)
            if bilevel:
                arr = np.where(arr >= 128, 255, 0).astype(np.uint8)
        elif not bilevel and "/DCTDecode" in filt_names:
            continue  # already JPEG at target res: re-encoding only loses quality
        h, w = arr.shape[:2]

        if bilevel:
            data, flt = _encode_g4(arr), Name.CCITTFaxDecode
            parms = Dictionary(K=-1, Columns=w, Rows=h, BlackIs1=True)
            bpc, cs = 1, Name.DeviceGray
        else:
            data, flt, parms = _encode_jpeg(arr, preset.quality), Name.DCTDecode, None
            bpc, cs = 8, (Name.DeviceGray if arr.ndim == 2 else Name.DeviceRGB)

        if len(data) >= old_size * 0.97 and scale == 1.0:
            continue  # not worth it
        obj.write(data, filter=flt, decode_parms=parms, type_check=False)
        obj.Width, obj.Height = w, h
        obj.BitsPerComponent = bpc
        obj.ColorSpace = cs
        for key in ("/Decode", "/Intent"):
            if key in obj:
                del obj[key]
        report.images_rewritten += 1


def compress(src: str | os.PathLike, dst: str | os.PathLike, preset: str = "balanced",
             dpi: int | None = None, progress: Callable | None = None,
             cancel: threading.Event | None = None) -> CompressReport:
    src, dst = Path(src), Path(dst)
    p = PRESETS[preset]
    dpi = dpi or p.dpi
    report = CompressReport(preset=preset, dpi=dpi, before=src.stat().st_size, after=0)

    doc = fitz.open(src)
    tmp = dst.with_suffix(".tmp")
    with pikepdf.open(src) as pdf:
        _rewrite_images(doc, pdf, p, dpi, report, progress, cancel)
        doc.close()
        try:
            pdf.remove_unreferenced_resources()
        except Exception:
            pass
        pdf.save(tmp, compress_streams=True, object_stream_mode=pikepdf.ObjectStreamMode.generate)

    if tmp.stat().st_size >= report.before:
        shutil.copyfile(src, dst)  # never make things worse
        tmp.unlink()
        report.notes.append("compression did not reduce size: kept as-is")
    else:
        os.replace(tmp, dst)
    report.after = dst.stat().st_size
    return report
