# Third-party notices

Electron, PDFium, yazl, Sharp and other packages in the app keep the licence notices included with them.

Sharp includes libvips, used under the LGPL 3.0 or later, and the libraries listed at https://github.com/lovell/sharp-libvips/blob/main/THIRD-PARTY-NOTICES.md. libvips is a separate library file next to the app and can be replaced. In the Linux package, the names of GLib's functions inside libvips are changed by `tool/separate-glib.mjs` in the project's repository, so that they stay apart from the system's GLib.

Recast does not include FFmpeg or Ghostscript. It uses the copies installed on the computer.

## Built into the window

These are part of the window's own code and are used under the MIT licence:

- React, React DOM, React Scheduler, use-sync-external-store: Copyright (c) Meta Platforms, Inc. and affiliates.
- Base UI, Base UI utilities: Copyright (c) 2019 Material-UI SAS
- @floating-ui/core, @floating-ui/dom, @floating-ui/react-dom, @floating-ui/utils: Copyright (c) 2021-present Floating UI contributors
- Phosphor Icons: Copyright (c) 2020 Phosphor Icons
- tailwind-merge: Copyright (c) 2021 Dany Castillo

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
