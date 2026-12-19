# Cast FFmpeg x64 build

Run on an x86_64 Ubuntu host (Ubuntu 22.04 is recommended for the Linux
runtime baseline):

    bash build-x64.sh linux /path/to/output
    bash build-x64.sh win32 /path/to/output

The output contains ffmpeg/bin/ffmpeg[.exe] and
ffmpeg/third-party/{NOTICE.md,COPYING.LGPL,corresponding-source.tar.gz,build-materials.tar.gz}.
The build refuses to overwrite an existing ffmpeg directory. It needs curl,
sha256sum, tar, Python 3, CMake, Ninja, pkg-config, GCC/G++, make, Perl,
NASM, Git, patch and binutils. Windows additionally needs the x86_64 MinGW
POSIX GCC/G++ cross toolchain and binutils. On Ubuntu, install
`build-essential cmake ninja-build pkg-config nasm git patch binutils
g++-mingw-w64-x86-64-posix` and ensure Python 3 and curl are available.

The default is four parallel jobs; set LUMACAST_BUILD_JOBS to override.
For an offline rebuild, unpack corresponding-source.tar.gz and set
LUMACAST_SOURCE_DIR to the extracted directory. Extract build-materials.tar.gz
beside this script to obtain the same patch and helper. Every input is checked
against its pinned SHA-256. AMF contains only the public MIT headers; the
helper recreates the exact header archive from its pinned Git commit.

FFmpeg is built without GPL or nonfree options. The source includes the
upstream RIST close fix in rist-close.patch. SRT uses OpenSSL, librist uses
its bundled mbedTLS and cJSON, and OpenH264 is compiled from source. The
Windows build uses the Intel oneVPL dispatcher and the AMF and NVIDIA
headers. Hardware encoders require appropriate drivers on the target host.
The Windows output must be run on Windows to verify the advertised encoders
and protocols. Build and source archives are inputs to the Cast bundle;
separately verify target binaries and third-party redistribution terms before
publishing.
