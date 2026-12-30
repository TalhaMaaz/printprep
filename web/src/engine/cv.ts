// OpenCV.js (WebAssembly), loaded once per thread.
import cvModule from '@techstark/opencv-js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CV = any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Mat = any

let ready: Promise<CV> | null = null

export function loadCV(): Promise<CV> {
  ready ??= (async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let cv: any = cvModule
    if (typeof cv?.then === 'function') cv = await cv
    else if (!cv?.Mat) await new Promise<void>((r) => { cv.onRuntimeInitialized = () => r() })
    return cv
  })()
  return ready
}
