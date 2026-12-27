# Third-party notices

Electron, React, Base UI, Phosphor Icons, PDFium, yazl, Sharp and other dependencies keep the licence notices included with their packages.

Sharp includes libvips, used under the LGPL 3.0 or later, and the libraries listed at https://github.com/lovell/sharp-libvips/blob/main/THIRD-PARTY-NOTICES.md. libvips is a separate library file next to the app and can be replaced. In the Linux package, the names of GLib's functions inside libvips are changed by `tool/separate-glib.mjs` in the project's repository, so that they stay apart from the system's GLib.

Recast does not include FFmpeg or Ghostscript. It uses the copies installed on the computer.
