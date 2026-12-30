import { Smartphone, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type Session } from '../lib/api'
import { IconButton, Modal, Spinner } from './ui'

/** Shows the QR code / address to open PrintPrep on a phone on the same Wi-Fi. */
export function PhoneDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [s, setS] = useState<Session | null>(null)
  useEffect(() => { if (open) api.session().then(setS).catch(() => setS(null)) }, [open])

  return (
    <Modal open={open} onClose={onClose} labelledBy="phone-title">
      <div className="flex items-center justify-between px-5 pt-4 pb-1">
        <h2 id="phone-title" className="flex items-center gap-2 text-[15px] font-semibold"><Smartphone className="size-4" /> Open on your phone</h2>
        <IconButton label="Close" onClick={onClose}><X className="size-4" /></IconButton>
      </div>
      <div className="px-5 pb-5">
        {!s ? (
          <div className="flex justify-center py-10"><Spinner className="size-5 text-muted" /></div>
        ) : s.lan_url ? (
          <div className="flex flex-col items-center gap-3 pt-2 text-center">
            <div className="rounded-xl bg-white p-2 [&_svg]:size-52" dangerouslySetInnerHTML={{ __html: s.qr_svg ?? '' }} />
            <div className="text-[12.5px] text-muted">Scan with your phone’s camera, or type:</div>
            <code className="rounded-lg bg-sunken px-3 py-1.5 font-mono text-[13px] text-text select-all">{s.lan_url}</code>
            <p className="text-[11.5px] leading-snug text-faint">
              {s.hosted
                ? 'Works from anywhere. The phone will ask for the same password.'
                : <>Phone and computer must be on the same Wi-Fi. Nothing leaves your network.
                  {s.pin_required ? ' The phone will ask for the PIN you started PrintPrep with.' : ''}</>}
            </p>
          </div>
        ) : (
          <div className="space-y-3 pt-2 text-[12.5px] text-muted">
            <p>Phone access is off. Stop PrintPrep (Ctrl+C in its terminal) and start it with:</p>
            <code className="block rounded-lg bg-sunken px-3 py-2 font-mono text-[12.5px] text-text">./run.sh --lan</code>
            <p>To make other people on your Wi-Fi enter a PIN first:</p>
            <code className="block rounded-lg bg-sunken px-3 py-2 font-mono text-[12.5px] text-text">./run.sh --lan --pin 1234</code>
          </div>
        )}
      </div>
    </Modal>
  )
}
