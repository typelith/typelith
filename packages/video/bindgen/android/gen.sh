#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/video over `jni` of `lith:ffi`:
# Framework MediaExtractor/MediaFormat/PlaybackParams + LapisVideo per-frame sink.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'lith/lapis/LapisVideo lith/lapis/LapisVideo$FailCallback lith/lapis/MediaHttp android/app/Activity android/app/Application android/app/Application$ActivityLifecycleCallbacks android/content/Context android/graphics/ImageFormat android/media/MediaCodecInfo$CodecProfileLevel android/media/MediaDataSource android/media/MediaExtractor android/media/MediaFormat android/media/MediaPlayer android/media/MediaPlayer$TrackInfo android/media/MediaPlayer$OnVideoSizeChangedListener android/media/MediaPlayer$OnInfoListener android/media/PlaybackParams android/net/Uri android/os/Build$VERSION android/os/Bundle java/io/File java/util/HashMap java/util/AbstractMap java/util/Map' -- \
  --roots 'LapisVideo,LapisVideo$FailCallback,MediaHttp,Activity,Application,Application$ActivityLifecycleCallbacks,Context,ImageFormat,MediaCodecInfo$CodecProfileLevel,MediaExtractor,MediaFormat,MediaPlayer,MediaPlayer$TrackInfo,MediaPlayer$OnVideoSizeChangedListener,PlaybackParams,Uri,Build$VERSION,File,HashMap' \
  --members 'LapisVideo=<init>(Llith/lapis/LapisVideo$FailCallback;)V,slot,receivedFrame,shownFrame,transfer,width,height,failure,bind,finishProbe,reattach,fail,stop,close' \
  --members 'LapisVideo$FailCallback'=onFailure \
  --members MediaHttp=copy,live,head,failureCode,failureMessage,close \
  --members Activity=isFinishing \
  --members Application=registerActivityLifecycleCallbacks,unregisterActivityLifecycleCallbacks \
  --members 'Application$ActivityLifecycleCallbacks'=onActivityCreated,onActivityStarted,onActivityResumed,onActivityPaused,onActivityStopped,onActivitySaveInstanceState,onActivityDestroyed \
  --members Bundle=- \
  --members Context=getCacheDir \
  --members ImageFormat=YUV_420_888 \
  --members 'MediaCodecInfo$CodecProfileLevel'=HEVCProfileMain,HEVCProfileMain10,AVCProfileBaseline,AVCProfileConstrainedBaseline,AVCProfileMain,AVCProfileHigh,AVCProfileConstrainedHigh \
  --members MediaDataSource=- \
  --members 'MediaExtractor=<init>()V,setDataSource(Landroid/media/MediaDataSource;)V,setDataSource(Landroid/content/Context;Landroid/net/Uri;Ljava/util/Map;)V,getTrackCount,getTrackFormat,release' \
  --members 'MediaFormat=KEY_MIME,KEY_ROTATION,KEY_COLOR_STANDARD,KEY_COLOR_RANGE,KEY_WIDTH,KEY_HEIGHT,KEY_COLOR_TRANSFER,KEY_PROFILE,COLOR_TRANSFER_ST2084,COLOR_TRANSFER_HLG,MIMETYPE_VIDEO_HEVC,MIMETYPE_VIDEO_AVC,getInteger(Ljava/lang/String;I)I,getString(Ljava/lang/String;)Ljava/lang/String;' \
  --members 'MediaPlayer=SEEK_CLOSEST,start,setVolume,getVideoWidth,getVideoHeight,getTrackInfo,getPlaybackParams,setPlaybackParams,seekTo(JI)V,getCurrentPosition,setOnVideoSizeChangedListener,setOnInfoListener' \
  --members 'MediaPlayer$TrackInfo'=MEDIA_TRACK_TYPE_VIDEO,getTrackType \
  --members 'MediaPlayer$OnVideoSizeChangedListener'=onVideoSizeChanged \
  --members 'MediaPlayer$OnInfoListener'=- \
  --members PlaybackParams=setSpeed \
  --members Uri=parse \
  --members 'Build$VERSION'=SDK_INT \
  --members 'File=getPath,createTempFile(Ljava/lang/String;Ljava/lang/String;Ljava/io/File;)Ljava/io/File;' \
  --members 'HashMap=<init>()V,put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;' \
  --members AbstractMap=- --members Map=- \
  --pool 'MediaExtractor=setDataSource(Landroid/media/MediaDataSource;)V,setDataSource(Landroid/content/Context;Landroid/net/Uri;Ljava/util/Map;)V'
