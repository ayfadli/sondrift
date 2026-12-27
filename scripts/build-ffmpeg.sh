#!/usr/bin/env bash
# Builds the FFmpeg that ships with the app: without GPL parts, and with nothing to install next to it.
#
#   scripts/build-ffmpeg.sh aarch64-apple-darwin     on a Mac with Apple Silicon
#   scripts/build-ffmpeg.sh x86_64-pc-windows-msvc   on Linux with mingw-w64
#
# Needs meson, ninja and pkg-config, and nasm for Windows. The programs, their licenses and the
# sources they were made from end up in app/src-tauri/ffmpeg/.
set -euo pipefail

target=${1:?which target?}
root=$(cd "$(dirname "$0")/.." && pwd)
out=$root/app/src-tauri/ffmpeg
work=$root/target/ffmpeg/$target
prefix=$work/prefix
jobs=$(getconf _NPROCESSORS_ONLN)
rm -rf "$work"
mkdir -p "$work" "$prefix" "$out/licenses" "$out/source"

# name, address, SHA-256
get() {
  local file=$out/source/${2##*/}
  [ -f "$file" ] || curl -fsSL --retry 3 -o "$file" "$2"
  echo "$3  $file" | shasum -a 256 -c - >&2
  mkdir "$work/$1"
  tar -xf "$file" -C "$work/$1" --strip-components 1
}
get ffmpeg https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz \
  1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433
get lame https://downloads.sourceforge.net/project/lame/lame/4.1/lame-4.1.tar.gz \
  9e429838b6f7d222c1c8b13aba22adf51a3dbb5e85ef835a1a9dc3d17967bb11
get dav1d https://code.videolan.org/videolan/dav1d/-/archive/1.5.5/dav1d-1.5.5.tar.bz2 \
  afc5378daba30eafd11d7b4f0ec863270d7b175f38393a2e1e0ff76f3a45c8b9

case $target in
  aarch64-apple-darwin)
    # The same as `minimumSystemVersion` in tauri.conf.json.
    export MACOSX_DEPLOYMENT_TARGET=14.0
    exe='' lame=() dav1d=()
    ffmpeg=(--enable-videotoolbox)
    ;;
  x86_64-pc-windows-msvc)
    exe=.exe
    lame=(--host=x86_64-w64-mingw32)
    dav1d=(--cross-file "$work/dav1d/package/crossfiles/x86_64-w64-mingw32.meson")
    ffmpeg=(--enable-mediafoundation --enable-w32threads --arch=x86_64 --target-os=mingw32
      --cross-prefix=x86_64-w64-mingw32- --pkg-config=pkg-config --extra-ldflags=-static)
    ;;
  *) echo "unknown target $target" >&2 && exit 1 ;;
esac

# MP3 export
cd "$work/lame"
./configure --prefix="$prefix" --disable-shared --enable-static --disable-frontend \
  --disable-decoder ${lame[@]+"${lame[@]}"}
make -j "$jobs"
make install

# AV1 pictures, for which FFmpeg has no software decoder of its own
cd "$work/dav1d"
meson setup build --prefix="$prefix" --libdir=lib --buildtype=release --default-library=static \
  -Denable_tools=false -Denable_tests=false ${dav1d[@]+"${dav1d[@]}"}
ninja -C build install

cd "$work/ffmpeg"
# The app opens local files only. The tests make their sounds and pictures with lavfi.
PKG_CONFIG_LIBDIR=$prefix/lib/pkgconfig ./configure --prefix="$prefix" --pkg-config-flags=--static \
  --extra-cflags="-I$prefix/include" --extra-ldflags="-L$prefix/lib" \
  --disable-autodetect --disable-network --disable-doc --disable-ffplay --disable-debug \
  --disable-indevs --enable-indev=lavfi --disable-outdevs \
  --enable-zlib --enable-libmp3lame --enable-libdav1d "${ffmpeg[@]}" ||
  { tail -40 ffbuild/config.log && exit 1; }
make -j "$jobs"
make install

for program in ffmpeg ffprobe; do
  cp "$prefix/bin/$program$exe" "$out/$program-$target$exe"
done
cp COPYING.LGPLv2.1 "$out/licenses/FFmpeg.txt"
cp "$work/lame/COPYING" "$out/licenses/LAME.txt"
cp "$work/dav1d/COPYING" "$out/licenses/dav1d.txt"
cat > "$out/licenses/README.txt" <<TEXT
Sondrift runs FFmpeg and FFprobe as separate programs. They are not changed, and contain LAME and
dav1d. You may replace them with your own builds of the same names.

FFmpeg 9.1   https://ffmpeg.org                       LGPL 2.1 or later, FFmpeg.txt
LAME 4.1     https://lame.sourceforge.io              LGPL 2.0 or later, LAME.txt
dav1d 1.5.5  https://code.videolan.org/videolan/dav1d BSD 2-Clause, dav1d.txt

The exact sources and the script that builds them are published with every version at
https://github.com/ayfadli/sondrift
TEXT
ls -l "$out"
