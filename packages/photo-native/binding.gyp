{
  "target_defaults": {
    "cflags_cc": ["-std=c++17", "-O3"],
    "cflags!": ["-O2", "-fno-exceptions"],
    "cflags_cc!": ["-O2", "-fno-exceptions", "-fno-rtti", "-std=gnu++17", "-std=gnu++20"],
    # Node's own settings are laid over the ones in here, and those of a configuration over
    # those of a target. Only a condition inside the configuration comes after both.
    "configurations": {
      "Release": {
        "conditions": [["OS=='win'", {
          # Makes the standard library end the process where it should throw.
          "defines!": ["_HAS_EXCEPTIONS=0"],
          "msvs_settings": {
            "VCCLCompilerTool": {
              "AdditionalOptions!": ["-std:c++20"],
              "LanguageStandard": "stdcpp17",
              "ExceptionHandling": 1,
              "RuntimeTypeInfo": "true",
              # Link-time code generation crashes the compiler (C1001).
              "WholeProgramOptimization": "false"
            },
            "VCLibrarianTool": { "AdditionalOptions!": ["/LTCG:INCREMENTAL"] },
            "VCLinkerTool": { "AdditionalOptions!": ["/LTCG:INCREMENTAL"] }
          }
        }], ["OS=='mac'", {
          "xcode_settings": {
            "CLANG_CXX_LANGUAGE_STANDARD": "c++17",
            "GCC_ENABLE_CPP_EXCEPTIONS": "YES",
            "GCC_ENABLE_CPP_RTTI": "YES"
          }
        }]]
      }
    }
  },
  "targets": [
    {
      "target_name": "libraw",
      "type": "static_library",
      "include_dirs": ["vendor/libraw"],
      "defines": ["LIBRAW_NODLL", "LIBRAW_LIBRARY_BUILD", "NO_LCMS", "NO_JPEG", "NO_JASPER"],
      "cflags_cc": ["-w"],
      "xcode_settings": { "WARNING_CFLAGS": ["-w"] },
      "msvs_settings": { "VCCLCompilerTool": { "WarningLevel": 0 } },
      "conditions": [["OS=='win'", { "defines": ["WIN32", "NOMINMAX", "_CRT_SECURE_NO_WARNINGS"] }]],
      "sources": [
        "vendor/libraw/src/decoders/canon_600.cpp",
        "vendor/libraw/src/decoders/crx.cpp",
        "vendor/libraw/src/decoders/decoders_dcraw.cpp",
        "vendor/libraw/src/decoders/decoders_libraw.cpp",
        "vendor/libraw/src/decoders/decoders_libraw_dcrdefs.cpp",
        "vendor/libraw/src/decoders/dng.cpp",
        "vendor/libraw/src/decoders/fp_dng.cpp",
        "vendor/libraw/src/decoders/fuji_compressed.cpp",
        "vendor/libraw/src/decoders/generic.cpp",
        "vendor/libraw/src/decoders/kodak_decoders.cpp",
        "vendor/libraw/src/decoders/load_mfbacks.cpp",
        "vendor/libraw/src/decoders/smal.cpp",
        "vendor/libraw/src/decoders/unpack.cpp",
        "vendor/libraw/src/decoders/unpack_thumb.cpp",
        "vendor/libraw/src/demosaic/aahd_demosaic.cpp",
        "vendor/libraw/src/demosaic/ahd_demosaic.cpp",
        "vendor/libraw/src/demosaic/dcb_demosaic.cpp",
        "vendor/libraw/src/demosaic/dht_demosaic.cpp",
        "vendor/libraw/src/demosaic/misc_demosaic.cpp",
        "vendor/libraw/src/demosaic/xtrans_demosaic.cpp",
        "vendor/libraw/src/integration/dngsdk_glue.cpp",
        "vendor/libraw/src/integration/rawspeed_glue.cpp",
        "vendor/libraw/src/libraw_c_api.cpp",
        "vendor/libraw/src/libraw_datastream.cpp",
        "vendor/libraw/src/metadata/adobepano.cpp",
        "vendor/libraw/src/metadata/canon.cpp",
        "vendor/libraw/src/metadata/ciff.cpp",
        "vendor/libraw/src/metadata/cr3_parser.cpp",
        "vendor/libraw/src/metadata/epson.cpp",
        "vendor/libraw/src/metadata/exif_gps.cpp",
        "vendor/libraw/src/metadata/fuji.cpp",
        "vendor/libraw/src/metadata/hasselblad_model.cpp",
        "vendor/libraw/src/metadata/identify.cpp",
        "vendor/libraw/src/metadata/identify_tools.cpp",
        "vendor/libraw/src/metadata/kodak.cpp",
        "vendor/libraw/src/metadata/leica.cpp",
        "vendor/libraw/src/metadata/makernotes.cpp",
        "vendor/libraw/src/metadata/mediumformat.cpp",
        "vendor/libraw/src/metadata/minolta.cpp",
        "vendor/libraw/src/metadata/misc_parsers.cpp",
        "vendor/libraw/src/metadata/nikon.cpp",
        "vendor/libraw/src/metadata/normalize_model.cpp",
        "vendor/libraw/src/metadata/olympus.cpp",
        "vendor/libraw/src/metadata/p1.cpp",
        "vendor/libraw/src/metadata/pentax.cpp",
        "vendor/libraw/src/metadata/samsung.cpp",
        "vendor/libraw/src/metadata/sony.cpp",
        "vendor/libraw/src/metadata/tiff.cpp",
        "vendor/libraw/src/postprocessing/aspect_ratio.cpp",
        "vendor/libraw/src/postprocessing/dcraw_process.cpp",
        "vendor/libraw/src/postprocessing/mem_image.cpp",
        "vendor/libraw/src/postprocessing/postprocessing_aux.cpp",
        "vendor/libraw/src/postprocessing/postprocessing_utils.cpp",
        "vendor/libraw/src/postprocessing/postprocessing_utils_dcrdefs.cpp",
        "vendor/libraw/src/preprocessing/ext_preprocess.cpp",
        "vendor/libraw/src/preprocessing/raw2image.cpp",
        "vendor/libraw/src/preprocessing/subtract_black.cpp",
        "vendor/libraw/src/tables/cameralist.cpp",
        "vendor/libraw/src/tables/colorconst.cpp",
        "vendor/libraw/src/tables/colordata.cpp",
        "vendor/libraw/src/tables/wblists.cpp",
        "vendor/libraw/src/utils/curves.cpp",
        "vendor/libraw/src/utils/decoder_info.cpp",
        "vendor/libraw/src/utils/init_close_utils.cpp",
        "vendor/libraw/src/utils/open.cpp",
        "vendor/libraw/src/utils/phaseone_processing.cpp",
        "vendor/libraw/src/utils/read_utils.cpp",
        "vendor/libraw/src/utils/thumb_utils.cpp",
        "vendor/libraw/src/utils/utils_dcraw.cpp",
        "vendor/libraw/src/utils/utils_libraw.cpp",
        "vendor/libraw/src/write/apply_profile.cpp",
        "vendor/libraw/src/write/file_write.cpp",
        "vendor/libraw/src/write/tiff_writer.cpp",
        "vendor/libraw/src/x3f/x3f_parse_process.cpp",
        "vendor/libraw/src/x3f/x3f_utils_patched.cpp"
      ]
    },
    {
      "target_name": "photo_native",
      "dependencies": ["libraw"],
      "include_dirs": ["<!@(node -p \"require('node-addon-api').include\")", "vendor/libraw/libraw", "vendor/facedetection"],
      # The last one: an answer that arrives while its thread ends is dropped, not a crash.
      "defines": ["NAPI_CPP_EXCEPTIONS", "NAPI_VERSION=8", "LIBRAW_NODLL", "NODE_API_SWALLOW_UNTHROWABLE_EXCEPTIONS"],
      "win_delay_load_hook": "true",
      "conditions": [
        ["OS=='win'", { "defines": ["NOMINMAX", "_USE_MATH_DEFINES"], "libraries": ["ws2_32.lib"] }],
        ["OS=='linux'", { "cflags_cc": ["-fvisibility=hidden"], "ldflags": ["-Wl,--exclude-libs,ALL"], "libraries": ["-lpthread"] }]
      ],
      "sources": [
        "src/addon.cc",
        "src/auto_light.cc",
        "src/color.cc",
        "src/detail.cc",
        "src/develop.cc",
        "src/faces.cc",
        "src/guide.cc",
        "src/heal.cc",
        "src/mask.cc",
        "src/measure.cc",
        "src/parallel.cc",
        "src/photo.cc",
        "src/prepare.cc",
        "src/raw_read.cc",
        "src/recipe_read.cc",
        "src/render.cc",
        "src/scheduler.cc",
        "src/start_look.cc",
        "src/tilt.cc",
        "src/tone.cc",
        "src/warp.cc",
        "src/xtrans.cc",
        "vendor/facedetection/facedetectcnn.cpp",
        "vendor/facedetection/facedetectcnn-data.cpp",
        "vendor/facedetection/facedetectcnn-model.cpp"
      ]
    }
  ]
}
