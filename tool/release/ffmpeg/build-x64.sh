#!/usr/bin/env bash
# Build Cast's FFmpeg from pinned sources on x86_64 Ubuntu. See BUILD.md.
set -euo pipefail

target=${1:?usage: build-x64.sh linux|win32 OUTPUT_DIRECTORY}
out=${2:?usage: build-x64.sh linux|win32 OUTPUT_DIRECTORY}
[[ "$target" == linux || "$target" == win32 ]] || { echo "Invalid target: $target" >&2; exit 2; }
[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]] || { echo "Requires x86_64 Linux" >&2; exit 2; }
script_dir="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
[[ ! -e "$out/ffmpeg" ]] || { echo "Output already has ffmpeg/" >&2; exit 2; }

for tool in curl sha256sum tar python3 cmake ninja pkg-config gcc g++ make perl nasm git patch readelf; do
  command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 2; }
done
if [[ "$target" == win32 ]]; then
  for tool in x86_64-w64-mingw32-gcc-posix x86_64-w64-mingw32-g++-posix x86_64-w64-mingw32-ar x86_64-w64-mingw32-ranlib x86_64-w64-mingw32-nm x86_64-w64-mingw32-strip x86_64-w64-mingw32-objdump; do
    command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 2; }
  done
fi

work="$(mktemp -d "${RUNNER_TEMP:-/tmp}/cast-ffmpeg-XXXXXX")"
cleanup() { python3 -c 'import shutil,sys; shutil.rmtree(sys.argv[1])' "$work"; }
trap cleanup EXIT
archives="$work/archives"
prefix="$work/prefix"
mkdir -p "$archives" "$prefix" "$work/src" "$work/build"

# LUMACAST_SOURCE_DIR may point to the extracted corresponding-source archive.
get() {
  local name="$1" digest="$2" url="$3"
  if [[ -n "${LUMACAST_SOURCE_DIR:-}" ]]; then
    cp "$LUMACAST_SOURCE_DIR/$name" "$archives/$name"
  else
    curl -fsSL --retry 3 --connect-timeout 30 "$url" -o "$archives/$name"
  fi
  echo "$digest  $archives/$name" | sha256sum -c -
}
get ffmpeg-8.0.3.tar.xz 6136812ea6d4e68bdba27e33c2a94382711cdf4f8602ffef056ff792bd6f9818 https://ffmpeg.org/releases/ffmpeg-8.0.3.tar.xz
get srt-1.5.4.tar.gz d0a8b600fe1b4eaaf6277530e3cfc8f15b8ce4035f16af4a5eb5d4b123640cdd https://github.com/Haivision/srt/archive/refs/tags/v1.5.4.tar.gz
get librist-0.2.11.tar.gz 84e413fa9a1bc4e2607ecc0e51add363e1bc5ad42f7cc5baec7b253e8f685ad3 https://code.videolan.org/rist/librist/-/archive/v0.2.11/librist-v0.2.11.tar.gz
get openssl-3.5.3.tar.gz c9489d2abcf943cdc8329a57092331c598a402938054dc3a22218aea8a8ec3bf https://github.com/openssl/openssl/releases/download/openssl-3.5.3/openssl-3.5.3.tar.gz
get openh264.tar.gz 2238d3e5956ef0d288dd43842a0220015cf72c4327d98684e8bc47ffa7cf5308 https://codeload.github.com/cisco/openh264/tar.gz/1bca62311e447fd9c39fc93de2c4b96cd5ce971c
get meson-1.9.1-py3-none-any.whl f824ab770c041a202f532f69e114c971918ed2daff7ea56583d80642564598d0 https://files.pythonhosted.org/packages/9c/07/b48592d325cb86682829f05216e4efb2dc881762b8f1bafb48b57442307a/meson-1.9.1-py3-none-any.whl
if [[ "$target" == win32 ]]; then
  get libvpl.tar.gz deb2641c23f4350f8dbe965be6e424e59fa6696c7b5528ceb9d77a29244cccc4 https://codeload.github.com/intel/libvpl/tar.gz/412c5cffe3022d5ebb8a955c3b30afe7bd2e3929
  get nv-codec-headers.tar.gz 625ddd8f2a603699fdba101bebcde0e7a97bcc7b8a82ec7f45a7d06d61336597 https://codeload.github.com/FFmpeg/nv-codec-headers/tar.gz/ced4f8eba3ba5dd431932cba17928f0dffdaeb2b
  if [[ -n "${LUMACAST_SOURCE_DIR:-}" ]]; then
    cp "$LUMACAST_SOURCE_DIR/amf-headers.tar" "$archives/amf-headers.tar"
  else
    # The full AMF tarball contains unrelated SDKs and is hundreds of MB.
    git init -q "$work/amf-git"
    git -C "$work/amf-git" remote add origin https://github.com/GPUOpen-LibrariesAndSDKs/AMF.git
    git -C "$work/amf-git" config remote.origin.promisor true
    git -C "$work/amf-git" config remote.origin.partialclonefilter blob:none
    git -C "$work/amf-git" sparse-checkout init --no-cone
    git -C "$work/amf-git" sparse-checkout set --no-cone /amf/public/include/ /LICENSE.txt
    git -C "$work/amf-git" fetch --depth=1 --filter=blob:none origin 57ee0cfb0e1a08d9041f77435653794c1b012be0
    git -C "$work/amf-git" checkout -q --detach FETCH_HEAD
    python3 "$script_dir/make-amf-headers.py" "$work/amf-git" "$archives/amf-headers.tar"
  fi
  echo "8a5899e55e3db17400bc9af37054d40d0492489f1df068c1e008b5d2c36327cd  $archives/amf-headers.tar" | sha256sum -c -
fi

unpack() {
  mkdir -p "$work/src/$1"
  tar -xf "$archives/$2" -C "$work/src/$1" --strip-components=1
}
unpack ffmpeg ffmpeg-8.0.3.tar.xz
echo "34ca26a918d1b6ea912c662494ed39e48ae7f40046f00d4ed5174cd4c69a81b5  $script_dir/rist-close.patch" | sha256sum -c -
patch -p1 --forward -d "$work/src/ffmpeg" < "$script_dir/rist-close.patch"
cp "$script_dir/rist-close.patch" "$archives/rist-close.patch"
unpack srt srt-1.5.4.tar.gz
unpack rist librist-0.2.11.tar.gz
unpack openssl openssl-3.5.3.tar.gz
unpack openh264 openh264.tar.gz
python3 -m zipfile -e "$archives/meson-1.9.1-py3-none-any.whl" "$work/meson"
export PYTHONPATH="$work/meson" PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig" PKG_CONFIG_PATH="$prefix/lib/pkgconfig"
export PATH="$prefix/bin:$PATH"
export SOURCE_DATE_EPOCH=1760000000
jobs=${LUMACAST_BUILD_JOBS:-4}
[[ "$jobs" =~ ^[1-9][0-9]*$ ]] || { echo "Invalid job count" >&2; exit 2; }
cmake_args=(-DCMAKE_BUILD_TYPE=Release "-DCMAKE_INSTALL_PREFIX=$prefix" -DCMAKE_INSTALL_LIBDIR=lib)
ff_args=(--disable-autodetect --disable-gpl --disable-nonfree --enable-version3
  --disable-shared --enable-static --disable-doc --disable-ffplay --disable-ffprobe
  --enable-libsrt --enable-librist --enable-libopenh264 --enable-openssl
  '--enable-protocol=rtmp,rtmps,tls,libsrt,librist' --pkg-config-flags=--static
  "--extra-cflags=-I$prefix/include" "--extra-ldflags=-L$prefix/lib" --extra-libs=-lstdc++)
cc=gcc; cxx=g++
open_args=(OS=linux ARCH=x86_64 "PREFIX=$prefix" USE_ASM=Yes)

if [[ "$target" == win32 ]]; then
  cc=x86_64-w64-mingw32-gcc-posix
  cxx=x86_64-w64-mingw32-g++-posix
  cat > "$work/windows.cmake" <<EOF
set(CMAKE_SYSTEM_NAME Windows)
set(CMAKE_SYSTEM_PROCESSOR x86_64)
set(CMAKE_C_COMPILER $cc)
set(CMAKE_CXX_COMPILER $cxx)
set(CMAKE_RC_COMPILER x86_64-w64-mingw32-windres)
set(CMAKE_FIND_ROOT_PATH "$prefix" /usr/x86_64-w64-mingw32)
set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_PACKAGE ONLY)
EOF
  cat > "$work/windows.meson" <<EOF
[binaries]
c = '$cc'
cpp = '$cxx'
ar = 'x86_64-w64-mingw32-ar'
strip = 'x86_64-w64-mingw32-strip'
pkg-config = 'pkg-config'
[host_machine]
system = 'windows'
cpu_family = 'x86_64'
cpu = 'x86_64'
endian = 'little'
[properties]
needs_exe_wrapper = true
EOF
  cmake_args+=("-DCMAKE_TOOLCHAIN_FILE=$work/windows.cmake")
  # The native pkg-config reads the isolated target prefix. MinGW has no prefixed wrapper.
  ff_args+=(--pkg-config=pkg-config --target-os=mingw32 --arch=x86_64 --cross-prefix=x86_64-w64-mingw32-
    "--cc=$cc" "--cxx=$cxx" --enable-amf --enable-ffnvcodec --enable-nvenc --enable-libvpl --enable-d3d11va --enable-dxva2 --enable-mediafoundation
    '--enable-encoder=h264_mf,h264_nvenc,h264_qsv,h264_amf,libopenh264,aac'
    "--extra-ldflags=-L$prefix/lib -static -static-libgcc -static-libstdc++"
    "--extra-libs=-lstdc++ -lwinpthread -lws2_32 -lcrypt32 -lbcrypt")
  open_args=(OS=mingw_nt ARCH=x86_64 "PREFIX=$prefix" USE_ASM=Yes
    "CC=$cc" "CXX=$cxx" AR=x86_64-w64-mingw32-ar)
  unpack vpl libvpl.tar.gz
  unpack nv nv-codec-headers.tar.gz
  unpack amf amf-headers.tar
  mkdir -p "$prefix/include/AMF"
  cp -R "$work/src/amf/public/include/." "$prefix/include/AMF/"
  make -C "$work/src/nv" PREFIX="$prefix" install
  # Match the MinGW compatibility fix used by FFmpeg-Builds.
  python3 - "$work/src/vpl/libvpl/src/windows/mfx_dispatcher_defs.h" <<'PY'
import pathlib, sys
p = pathlib.Path(sys.argv[1])
s = p.read_text()
s = s.replace("#if _MSC_VER < 1400", "#if defined(_MSC_VER) && _MSC_VER < 1400")
p.write_text(s)
PY
  cmake -S "$work/src/vpl" -B "$work/build/vpl" "${cmake_args[@]}" \
    -DBUILD_SHARED_LIBS=OFF -DBUILD_TESTS=OFF -DBUILD_EXAMPLES=OFF -DINSTALL_EXAMPLES=OFF
  cmake --build "$work/build/vpl" -j "$jobs"
  cmake --install "$work/build/vpl"
  sed -i '/^Libs.private:/s/$/ -lstdc++ -lwinpthread/' "$prefix/lib/pkgconfig/vpl.pc"
  pkg-config --static --cflags --libs 'vpl >= 2.6'
fi

(
  cd "$work/src/openssl"
  if [[ "$target" == win32 ]]; then
    perl Configure mingw64 --cross-compile-prefix=x86_64-w64-mingw32- \
      "--prefix=$prefix" --libdir=lib no-shared no-tests no-module no-legacy no-zlib
  else
    perl Configure linux-x86_64 "--prefix=$prefix" --libdir=lib no-shared no-tests no-module no-legacy no-zlib
  fi
  make -j "$jobs" build_sw
  make install_sw
)
cmake -S "$work/src/srt" -B "$work/build/srt" "${cmake_args[@]}" \
  -DENABLE_SHARED=OFF -DENABLE_STATIC=ON -DENABLE_APPS=OFF -DENABLE_TESTING=OFF \
  -DENABLE_ENCRYPTION=ON -DUSE_ENCLIB=openssl-evp -DOPENSSL_USE_STATIC_LIBS=TRUE \
  "-DOPENSSL_ROOT_DIR=$prefix" "-DCMAKE_PREFIX_PATH=$prefix"
cmake --build "$work/build/srt" -j "$jobs"
cmake --install "$work/build/srt"
if [[ "$target" == win32 ]]; then
  # SRT exports the C++ compiler's implicit -lgcc_s even for static consumers.
  # Let MinGW select its static exception runtime for the final executable.
  sed -i -E '/^Libs(\.private)?:/s/(^|[[:space:]])-lgcc_s\b/\1/g' "$prefix/lib/pkgconfig/srt.pc"
fi
meson_args=(--prefix "$prefix" --libdir lib --buildtype release --default-library static
  --wrap-mode nodownload -Dbuiltin_mbedtls=true -Dbuiltin_cjson=true
  -Duse_mbedtls=true -Dfallback_builtin=false -Dbuilt_tools=false -Dtest=false)
if [[ "$target" == win32 ]]; then
  meson_args+=(--cross-file "$work/windows.meson" -Dhave_mingw_pthreads=true)
fi
python3 -m mesonbuild.mesonmain setup "$work/build/rist" "$work/src/rist" "${meson_args[@]}"
python3 -m mesonbuild.mesonmain compile -C "$work/build/rist" -j "$jobs"
python3 -m mesonbuild.mesonmain install -C "$work/build/rist"
make -C "$work/src/openh264" -j "$jobs" "${open_args[@]}" install-static
mkdir -p "$work/build/ffmpeg"
(
  cd "$work/build/ffmpeg"
  "$work/src/ffmpeg/configure" "${ff_args[@]}" || { tail -100 ffbuild/config.log; exit 1; }
  make -j "$jobs"
)
engine="$work/build/ffmpeg/ffmpeg"
[[ "$target" != win32 ]] || engine+=".exe"
[[ -s "$engine" ]] || { echo "FFmpeg build did not produce $engine" >&2; exit 1; }
if [[ "$target" == linux ]]; then
  "$engine" -hide_banner -L
  "$engine" -hide_banner -protocols > "$work/protocols.txt"
  "$engine" -hide_banner -encoders > "$work/encoders.txt"
  for feature in libopenh264 aac; do
    grep -Eq "(^|[[:space:]])$feature([[:space:]]|$)" "$work/encoders.txt" || { echo "Missing $feature" >&2; exit 1; }
  done
  for feature in srt rist rtmps tls; do
    grep -Eq "^[[:space:]]+${feature}[[:space:]]*$" "$work/protocols.txt" || { echo "Missing $feature" >&2; exit 1; }
  done
  readelf -d "$engine" > "$work/dynamic.txt"
  if grep NEEDED "$work/dynamic.txt" | grep -Ev '\[(lib(c|m|dl|rt|pthread|gcc_s|stdc\+\+)\.so(\.[0-9]+)*|ld-linux[^/]*\.so(\.[0-9]+)*)\]'; then
    echo "Unexpected shared library" >&2; exit 1
  fi
else
  x86_64-w64-mingw32-objdump -p "$engine" | sed -n 's/^[[:space:]]*DLL Name: //p' > "$work/imports.txt"
  if [[ ! -s "$work/imports.txt" ]] || grep -Ei '^lib(gcc|stdc|winpthread|srt|rist|ssl|crypto|vpl|openh264)' "$work/imports.txt"; then
    echo "Could not verify a self-contained Windows FFmpeg runtime" >&2; exit 1
  fi
fi

result="$work/result/ffmpeg"
mkdir -p "$result/bin" "$result/third-party/licenses"
cp "$engine" "$result/bin/"
cp "$work/src/ffmpeg/COPYING.LGPLv3" "$result/third-party/COPYING.LGPL"
cp "$work/src/ffmpeg/COPYING.GPLv3" "$result/third-party/licenses/FFmpeg-COPYING.GPLv3"
cp "$work/src/srt/LICENSE" "$result/third-party/licenses/SRT-LICENSE"
cp "$work/src/rist/contrib/mbedtls/LICENSE" "$result/third-party/licenses/MbedTLS-LICENSE"
sed -n '1,/^\*\//p' "$work/src/rist/contrib/contrib_cJSON/cjson/cJSON.c" > "$result/third-party/licenses/cJSON-LICENSE"
cp "$work/src/rist/COPYING" "$result/third-party/licenses/librist-COPYING"
cp "$work/src/openssl/LICENSE.txt" "$result/third-party/licenses/OpenSSL-LICENSE"
cp "$work/src/openh264/LICENSE" "$result/third-party/licenses/OpenH264-LICENSE"
if [[ "$target" == win32 ]]; then
  cp "$work/src/vpl/LICENSE" "$result/third-party/licenses/libvpl-LICENSE"
  cp "$work/src/amf/LICENSE.txt" "$result/third-party/licenses/AMF-LICENSE"
  cp "$work/src/nv/README" "$result/third-party/licenses/nv-codec-headers-README"
  mkdir -p "$result/third-party/licenses/nv-codec-headers"
  for header in "$work/src/nv/include/ffnvcodec/"*.h; do
    sed -n '1,/^ \*\//p' "$header" > "$result/third-party/licenses/nv-codec-headers/$(basename "$header").txt"
  done
fi
cat > "$result/third-party/NOTICE.md" <<EOF
# Cast FFmpeg ($target x64)
FFmpeg 8.0.3, built with LGPL version 3 and without GPL or nonfree options.
This executable uses SRT 1.5.4, librist 0.2.11 (with its bundled mbedTLS
and cJSON), OpenSSL 3.5.3 and OpenH264 (Cisco). Windows also uses the Intel
oneVPL dispatcher and the AMF and NVIDIA codec headers. Driver runtimes are
loaded from the host when hardware encoding is selected.

License texts are in licenses/. Exact sources are in corresponding-source.tar.gz;
the build script, instructions and tool versions are in build-materials.tar.gz.
The H.264 codec may be subject to patent licensing requirements in your jurisdiction.
EOF
tar -czf "$result/third-party/corresponding-source.tar.gz" -C "$archives" .
mkdir -p "$work/materials"
cp "$script_dir/build-x64.sh" "$script_dir/make-amf-headers.py" "$script_dir/BUILD.md" "$script_dir/rist-close.patch" "$work/materials/"
{
  echo "Target: $target x64"
  echo "OS: $(uname -a)"
  "$cc" --version
  "$cxx" --version
  cmake --version
  ninja --version
  nasm -v
  pkg-config --version
  echo "FFmpeg configure:"
  cat "$work/build/ffmpeg/ffbuild/config.mak" | sed -n '/^FFMPEG_CONFIGURATION=/p'
} > "$work/materials/toolchain.txt"
tar -czf "$result/third-party/build-materials.tar.gz" -C "$work/materials" .
cp -R "$result" "$out/"
echo "Prepared $out/ffmpeg for $target x64"
