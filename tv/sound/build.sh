#!/bin/bash
# Builds libsound.so (decoder.c with four of FFmpeg's decoders) for each kind of Android device, into
# tv/app/src/main/jniLibs. The results are part of the project: this only has to run after a change here.
#   tv/sound/build.sh <folder with FFmpeg's source code> <folder of the Android NDK>
# Last built with FFmpeg 9.1 and NDK 29.0.14206865. For Linux, macOS, and Git Bash on Windows.
set -euo pipefail
# The compiler and make are Windows programs in Git Bash: they need paths they understand.
path() { cd "$1"; pwd -W 2>/dev/null || pwd; }
here=$(path "$(dirname "$0")")
ffmpeg=$(path "$1")
ndk=$(path "$2")
bin=$(echo "$ndk"/toolchains/llvm/prebuilt/*/bin)
make=$(echo "$ndk"/prebuilt/*/bin/make)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

build() { # <Android's name for it> <the compiler's name for it> <options for FFmpeg…>
  local abi=$1 target=$2
  shift 2
  cp -r "$ffmpeg" "$work/$abi"
  cd "$work/$abi"
  export TMPDIR="$work/$abi" # (configure can't work with a Windows path there)
  # (--host-cc is for tools that run during a build. This one has none, but FFmpeg wants to see a compiler.)
  ./configure --enable-cross-compile --target-os=android "$@" \
    --cc="$bin/clang --target=$target" --host-cc="$bin/clang --target=$target" --ar="$bin/llvm-ar" --ranlib="$bin/llvm-ranlib" --nm="$bin/llvm-nm" --strip="$bin/llvm-strip" \
    --extra-cflags="-ffunction-sections -fdata-sections" \
    --disable-everything --disable-autodetect --disable-programs --disable-doc --disable-debug --enable-pic \
    --disable-avdevice --disable-avfilter --disable-avformat --disable-swresample --disable-swscale \
    --enable-decoder=mp2float,ac3,eac3,dca
  "$make" -j8 libavcodec/libavcodec.a libavutil/libavutil.a
  mkdir -p "$here/../app/src/main/jniLibs/$abi"
  "$bin/clang" --target="$target" -O2 -fPIC -shared -s -I. "$here/decoder.c" libavcodec/libavcodec.a libavutil/libavutil.a -lm \
    -Wl,--gc-sections -Wl,--exclude-libs,ALL -Wl,-Bsymbolic -Wl,-z,max-page-size=16384 \
    -o "$here/../app/src/main/jniLibs/$abi/libsound.so"
}

build arm64-v8a aarch64-linux-android26 --arch=aarch64 > "$work/arm64.log" 2>&1 &
build armeabi-v7a armv7a-linux-androideabi26 --arch=arm --cpu=armv7-a > "$work/arm.log" 2>&1 &
build x86_64 x86_64-linux-android26 --arch=x86_64 --disable-asm > "$work/x86_64.log" 2>&1 &
build x86 i686-linux-android26 --arch=x86 --disable-asm > "$work/x86.log" 2>&1 &
for job in $(jobs -p); do
  wait "$job" || { tail -n 30 "$work"/*.log; exit 1; }
done
ls -l "$here"/../app/src/main/jniLibs/*/libsound.so
