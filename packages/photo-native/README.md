# @lumacast/photo-native

The photo engine: reads RAW files, renders recipes, measures photos. Used
through `@lumacast/photo-imaging`, which adds file formats and scheduling.

`npm run build:photo-native` compiles it. `dev:flux`, `build:flux` and the tests
do that on their own when it is missing or older than its sources. It needs
Python 3 and a C++ compiler: Xcode command line tools on a Mac, Visual Studio
Build Tools on Windows, `build-essential` on Linux. The addon uses Node-API, so
the same file runs in Node and Electron.

A render goes through `prepare.cc` (geometry, repairs, noise; kept between
renders) and then `develop.cc` (light and colour, pixel by pixel). Screen and
export take the same path. Distances are given for the full-size photo and
scaled, so a small picture shows what the export will look like.

## Third-party code

| | Version | License |
| --- | --- | --- |
| `vendor/libraw` | [LibRaw 0.21.4](https://www.libraw.org/data/LibRaw-0.21.4.tar.gz), sha256 `6be43f19397e43214ff56aab056bf3ff4925ca14012ce5a1538a172406a09e63` | LGPL 2.1 (or CDDL 1.0) |
| `vendor/facedetection` | see [its README](vendor/facedetection/README.md) | BSD 3-clause |

LibRaw's files are unchanged except for one check in `crxMakeQStep`
(`src/decoders/crx.cpp`), marked there, against damaged CR3 files. The placeholder sources (`*_ph.cpp`), samples and
build files are left out. It is built without LCMS and JPEG support, so DNG
files with lossy compression cannot be opened. `src/xtrans.cc` follows LibRaw's
X-Trans demosaicing and is available under the same license.
