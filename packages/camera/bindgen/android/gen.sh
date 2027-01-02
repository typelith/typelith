#!/usr/bin/env bash
# Regenerates the Android bindings of @lapisui/camera over `jni` of `lith:ffi`:
# src/gen/android.gen.ts (framework Camera2 + LapisCamera per-frame sink) and
# src/gen/android-scanner.gen.ts (LapisScanner, for @lapisui/camera/scanner alone).
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisCamera android/app/Activity android/app/Application android/app/Application$ActivityLifecycleCallbacks android/graphics/ImageFormat android/hardware/camera2/CameraMetadata android/hardware/camera2/CameraManager android/hardware/camera2/CameraCharacteristics android/hardware/camera2/CameraCharacteristics$Key android/hardware/camera2/params/StreamConfigurationMap android/hardware/camera2/CameraDevice android/hardware/camera2/CameraDevice$StateCallback android/hardware/camera2/CameraCaptureSession android/hardware/camera2/CameraCaptureSession$StateCallback android/hardware/camera2/CameraCaptureSession$CaptureCallback android/hardware/camera2/CaptureFailure android/hardware/camera2/CaptureRequest android/hardware/camera2/CaptureRequest$Key android/hardware/camera2/CaptureRequest$Builder android/hardware/display/DisplayManager android/media/ImageReader android/media/ImageReader$OnImageAvailableListener android/os/Bundle android/os/Handler android/os/HandlerThread java/lang/Thread android/os/Looper android/util/Size android/view/Display android/view/Surface java/util/ArrayList java/util/AbstractList java/util/AbstractCollection java/util/List java/util/Collection' -- \
  --roots 'LapisCamera,Activity,Application,Application$ActivityLifecycleCallbacks,ImageFormat,CameraMetadata,CameraManager,CameraCharacteristics,StreamConfigurationMap,CameraDevice,CameraCaptureSession,CaptureFailure,CaptureRequest,CaptureRequest$Builder,DisplayManager,ImageReader,ImageReader$OnImageAvailableListener,Handler,HandlerThread,Size,Display,ArrayList' \
  --members 'LapisCamera=<init>(IZLandroid/view/Display;)V,turn,openFrames,closeFrames,setSlot,endSink,acquireJpeg' \
  --members Activity=isFinishing \
  --members Application=registerActivityLifecycleCallbacks,unregisterActivityLifecycleCallbacks \
  --members 'Application$ActivityLifecycleCallbacks'=onActivityCreated,onActivityStarted,onActivityResumed,onActivityPaused,onActivityStopped,onActivitySaveInstanceState,onActivityDestroyed \
  --members Bundle=- \
  --members ImageFormat=JPEG,YUV_420_888 \
  --members CameraMetadata=LENS_FACING_FRONT,LENS_FACING_BACK,CONTROL_AF_MODE_CONTINUOUS_PICTURE \
  --members 'CameraManager=getCameraIdList,getCameraCharacteristics,openCamera(Ljava/lang/String;Landroid/hardware/camera2/CameraDevice$StateCallback;Landroid/os/Handler;)V' \
  --members 'CameraCharacteristics=LENS_FACING,SENSOR_ORIENTATION,SCALER_STREAM_CONFIGURATION_MAP,get(Landroid/hardware/camera2/CameraCharacteristics$Key;)Ljava/lang/Object;' \
  --members 'CameraCharacteristics$Key'=- \
  --members 'StreamConfigurationMap=getOutputSizes(I)[Landroid/util/Size;' \
  --members 'CameraDevice=TEMPLATE_PREVIEW,TEMPLATE_STILL_CAPTURE,createCaptureSession(Ljava/util/List;Landroid/hardware/camera2/CameraCaptureSession$StateCallback;Landroid/os/Handler;)V,createCaptureRequest,close' \
  --members 'CameraDevice$StateCallback'=- \
  --members 'CameraCaptureSession=setRepeatingRequest(Landroid/hardware/camera2/CaptureRequest;Landroid/hardware/camera2/CameraCaptureSession$CaptureCallback;Landroid/os/Handler;)I,stopRepeating,capture(Landroid/hardware/camera2/CaptureRequest;Landroid/hardware/camera2/CameraCaptureSession$CaptureCallback;Landroid/os/Handler;)I' \
  --members 'CameraCaptureSession$StateCallback'=- \
  --members 'CameraCaptureSession$CaptureCallback'=- \
  --members CaptureFailure=getReason \
  --members CaptureRequest=CONTROL_AF_MODE,JPEG_ORIENTATION \
  --members 'CaptureRequest$Key'=- \
  --members 'CaptureRequest$Builder=addTarget,set(Landroid/hardware/camera2/CaptureRequest$Key;Ljava/lang/Object;)V,build' \
  --members DisplayManager=getDisplay \
  --members 'ImageReader=newInstance(IIII)Landroid/media/ImageReader;,setOnImageAvailableListener,getSurface,close' \
  --members 'ImageReader$OnImageAvailableListener'=onImageAvailable \
  --members 'Handler=<init>(Landroid/os/Looper;)V' \
  --members 'HandlerThread=<init>(Ljava/lang/String;)V,getLooper,quitSafely' \
  --members Thread=setDaemon,start \
  --members Looper=- \
  --members Size=getWidth,getHeight \
  --members Display=DEFAULT_DISPLAY \
  --members Surface=- \
  --members 'ArrayList=<init>()V,add(Ljava/lang/Object;)Z' \
  --members AbstractList=- --members AbstractCollection=- --members List=- --members Collection=- \
  --pool HandlerThread=getLooper
bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" --name android-scanner ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisScanner lith/lapis/LapisScanner$Callback lith/lapis/LapisCamera' -- \
  --roots 'LapisScanner,LapisScanner$Callback' \
  --members LapisScanner=start,stop \
  --members 'LapisScanner$Callback'=onResult \
  --members LapisCamera=-
