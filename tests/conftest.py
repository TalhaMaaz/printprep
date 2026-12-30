import os
import warnings
from pathlib import Path

import numpy as np
import pytest

warnings.filterwarnings("ignore", category=FutureWarning)


@pytest.fixture(scope="session", autouse=True)
def _isolated_data_dir(tmp_path_factory):
    d = tmp_path_factory.mktemp("appdata")
    os.environ["PRINTPREP_DATA"] = str(d)
    yield d


@pytest.fixture(scope="session")
def samples(tmp_path_factory) -> dict[str, Path]:
    from printprep.samples import make_samples

    return make_samples(tmp_path_factory.mktemp("samples"))


def render(path, index=0, dpi=72) -> np.ndarray:
    import pymupdf as fitz

    page = fitz.open(path)[index]
    pix = page.get_pixmap(dpi=dpi, alpha=False, colorspace=fitz.csRGB)
    return np.frombuffer(pix.samples, np.uint8).reshape(pix.h, pix.w, 3).copy()
