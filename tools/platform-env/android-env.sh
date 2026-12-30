# Source me after `nix build … android.nix -o ~/toolchains/android`:
# the SDK / NDK / build-tools / adb / emulator / JDK on PATH, the NDK clang for cargo's Android targets, the emulator as ANDROID_SERIAL.
export ANDROID_HOME=${ANDROID_HOME:-$HOME/toolchains/android/libexec/android-sdk}
export ANDROID_SDK_ROOT=$ANDROID_HOME ANDROID_NDK_HOME=$ANDROID_HOME/ndk/27.2.12479018
export LITH_ANDROID_JAR=$ANDROID_HOME/platforms/android-29/android.jar   # the binding baseline (bindgen, callback weaving)
export D8=$ANDROID_HOME/build-tools/35.0.0/d8 JAVAC=${JAVAC:-$HOME/toolchains/jdk21/bin/javac}
export PATH=$HOME/toolchains/android/bin:$ANDROID_HOME/build-tools/35.0.0:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$HOME/toolchains/jdk21/bin:$PATH
export ANDROID_EMULATOR_HOME=$HOME/.android ANDROID_AVD_HOME=$HOME/.android/avd
# A physical phone may be attached as well: every adb command here targets the emulator only; tests refuse non-emulator serials.
export ANDROID_SERIAL=${ANDROID_SERIAL:-emulator-5554}
# cargo / cc-rs for the Android targets (NDK r27c, API 29 = the minSdk of lith's Android triples)
NDKB=$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin
for a in x86_64 aarch64; do
  u=$(printf %s "$a" | tr a-z A-Z)
  export "CC_${a}_linux_android=$NDKB/${a}-linux-android29-clang" "CXX_${a}_linux_android=$NDKB/${a}-linux-android29-clang++" "AR_${a}_linux_android=$NDKB/llvm-ar"
  export "CARGO_TARGET_${u}_LINUX_ANDROID_LINKER=$NDKB/${a}-linux-android29-clang"
done
