# Third-party notices

## Lensfun database

Copyright Lensfun project and database contributors. https://lensfun.github.io/ and https://github.com/lensfun/lensfun.

The transformed calibration database in `data/lensfun/profiles.json` is CC BY-SA 3.0, not MIT. See `data/lensfun/COPYING` for the full license and `data/lensfun/README.md` for source revision and transformation details. These notices and the license accompany packaged apps under `licenses/`.

The TypeScript profile matcher and pixel renderer are independently implemented. No Lensfun C/C++ library source is incorporated. Mathematical models are documented in https://lensfun.github.io/manual/latest/group__Lens.html.

## Photo engine

The photo engine contains LibRaw 0.21.4 (copyright LibRaw LLC, with code by Dave Coffin and others), used under the LGPL 2.1, and libfacedetection (copyright Shiqi Yu), under the 3-clause BSD license. Its demosaicing of X-Trans sensors follows the one in LibRaw. The sources, with a list of the changes made to libfacedetection, are in `packages/photo-native/vendor` of the project's repository; the licenses are there too and accompany packaged apps next to the engine.

## Runtime dependencies

Electron, React, Base UI, Tailwind, Sharp/libvips, the MCP SDK, and other dependencies retain the license notices included with their distributed packages. libvips and LibRaw have licensing terms of their own; the application MIT license does not supersede them. In the Linux package, GLib's functions inside libvips are renamed by `tool/separate-glib.mjs`, so that they stay apart from the system's GLib.

## Research

Adobe documentation, RawPedia, darktable documentation, academic papers, and third-party agent skills were consulted for research. No Adobe algorithms, trained models, lens-profile files, or third-party skill text were copied into the application. The research report links the original sources.
