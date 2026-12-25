# Third-party notices

## Lensfun calibration database

The calibrated profile data embedded in the imaging runtime is a transformed
subset of the Lensfun contributors' database. It is licensed CC BY-SA 3.0. See
[`src/lensfun/README.md`](src/lensfun/README.md) and
[`src/lensfun/COPYING`](src/lensfun/COPYING) for attribution, source revision,
and license terms. The matcher and pixel renderer are independent
implementations.

## Runtime dependencies

Sharp/libvips and `exif-reader` retain the license notices included with their
distributed packages. LibRaw and libfacedetection are compiled into
`@lumacast/photo-native`; their licenses are in its `vendor` folder.
Applications that redistribute these should include their notices as well.
