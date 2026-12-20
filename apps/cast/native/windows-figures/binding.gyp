{
  "targets": [{
    "target_name": "windows_figures",
    "sources": ["windows-figures.cc"],
    "include_dirs": ["<!@(node -p \"require('node-addon-api').include\")"],
    "defines": ["NAPI_CPP_EXCEPTIONS", "NAPI_VERSION=8"],
    "libraries": ["psapi.lib"],
    "msvs_settings": {
      "VCCLCompilerTool": { "AdditionalOptions": ["/std:c++17"], "ExceptionHandling": 1 }
    }
  }]
}
