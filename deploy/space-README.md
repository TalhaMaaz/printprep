---
title: PrintPrep
emoji: 🖨️
colorFrom: blue
colorTo: gray
sdk: docker
app_port: 7860
pinned: false
short_description: Make PDFs print crisp, dark and booklet-ready
---

# PrintPrep

Turns PDFs into print-ready, optionally booklet-imposed PDFs.

This Space runs PrintPrep in **hosted mode**:

- everyone must enter the password stored in the `PRINTPREP_PASSWORD` secret;
- books can only be uploaded (never read from the server);
- uploaded books are deleted after 7 days without use, and whenever the Space restarts.
