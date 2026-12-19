# @lumacast/engine

The Cast NDI service, configuration and diagnostics. Main and the NDI utility
process own this package.

## Shutdown

Use the bounded blackout and destroy APIs when disabling or shutting down an
output. Frame dimensions are validated before native submission. The no-op
service provides the same interface when native output is unavailable.

See [NDI native setup](../ndi-native/README.md) for the addon and runtime.
