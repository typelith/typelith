#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/audio main entry over `jni` of `lith:ffi`:
# 0 microphone permissions! Framework MediaPlayer, metadata/state builders, LapisAudioSession, and MediaHttp.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'android/content/Context android/content/pm/PackageManager android/content/pm/ApplicationInfo android/content/pm/PackageItemInfo android/os/BaseBundle android/os/Bundle android/graphics/Bitmap android/graphics/BitmapFactory android/graphics/BitmapFactory$Options android/media/AudioAttributes android/media/AudioAttributes$Builder android/media/MediaDataSource android/media/MediaMetadata android/media/MediaMetadata$Builder android/media/MediaPlayer android/media/MediaPlayer$OnBufferingUpdateListener android/media/MediaPlayer$OnCompletionListener android/media/MediaPlayer$OnErrorListener android/media/MediaPlayer$OnPreparedListener android/media/session/PlaybackState android/media/session/PlaybackState$Builder android/net/Uri java/lang/Runnable java/util/HashMap java/util/AbstractMap java/util/Map lith/lapis/LapisAudioSession lith/lapis/LapisAudioSession$PauseHook lith/lapis/LapisAudioSession$SessionCallback lith/lapis/MediaHttp' -- \
  --roots 'Context,PackageManager,ApplicationInfo,PackageItemInfo,Bundle,BitmapFactory,BitmapFactory$Options,AudioAttributes,AudioAttributes$Builder,MediaMetadata,MediaMetadata$Builder,MediaPlayer,MediaPlayer$OnBufferingUpdateListener,MediaPlayer$OnCompletionListener,MediaPlayer$OnPreparedListener,PlaybackState,PlaybackState$Builder,Uri,Runnable,HashMap,LapisAudioSession,LapisAudioSession$PauseHook,LapisAudioSession$SessionCallback,MediaHttp' \
  --members 'Context=getPackageManager,getPackageName' \
  --members 'PackageManager=GET_META_DATA,getApplicationInfo(Ljava/lang/String;I)Landroid/content/pm/ApplicationInfo;' \
  --members ApplicationInfo=- --members PackageItemInfo=metaData \
  --members Bundle=- --members 'BaseBundle=getString(Ljava/lang/String;)Ljava/lang/String;' \
  --members Bitmap=- \
  --members 'BitmapFactory=decodeByteArray([BIILandroid/graphics/BitmapFactory$Options;)Landroid/graphics/Bitmap;' \
  --members 'BitmapFactory$Options=<init>()V,inJustDecodeBounds,inSampleSize,outWidth,outHeight' \
  --members AudioAttributes=USAGE_MEDIA,CONTENT_TYPE_MUSIC \
  --members 'AudioAttributes$Builder=<init>()V,setUsage,setContentType,build' \
  --members MediaDataSource=- \
  --members MediaMetadata=METADATA_KEY_TITLE,METADATA_KEY_ARTIST,METADATA_KEY_ALBUM,METADATA_KEY_ALBUM_ART \
  --members 'MediaMetadata$Builder=<init>()V,putString,putBitmap,build' \
  --members 'MediaPlayer=<init>()V,setAudioAttributes,setDataSource(Ljava/lang/String;)V,setDataSource(Landroid/content/Context;Landroid/net/Uri;Ljava/util/Map;)V,setDataSource(Landroid/media/MediaDataSource;)V,prepareAsync,start,pause,seekTo(I)V,getCurrentPosition,getDuration,isPlaying,setNextMediaPlayer,release,setOnBufferingUpdateListener,setOnErrorListener,setOnCompletionListener,setOnPreparedListener' \
  --members 'MediaPlayer$OnBufferingUpdateListener'=onBufferingUpdate \
  --members 'MediaPlayer$OnCompletionListener'=onCompletion \
  --members 'MediaPlayer$OnErrorListener'=- \
  --members 'MediaPlayer$OnPreparedListener'=onPrepared \
  --members PlaybackState=STATE_PLAYING,STATE_PAUSED,STATE_ERROR,PLAYBACK_POSITION_UNKNOWN,ACTION_PLAY,ACTION_PAUSE,ACTION_SEEK_TO,ACTION_SKIP_TO_NEXT,ACTION_SKIP_TO_PREVIOUS \
  --members 'PlaybackState$Builder=<init>()V,setActions,setState(IJF)Landroid/media/session/PlaybackState$Builder;,build' \
  --members Uri=parse,getScheme,getPath \
  --members Runnable=run \
  --members 'HashMap=<init>()V,put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;' \
  --members AbstractMap=- --members Map=- \
  --members LapisAudioSession=acquireFocus,releaseFocus,claimSession,updateSession,clearSessionMetadata,clearSession \
  --members 'LapisAudioSession$PauseHook'=onPause \
  --members 'LapisAudioSession$SessionCallback'=onPlay,onPause,onSkipToNext,onSkipToPrevious,onSeekTo \
  --members 'MediaHttp=REFUSED,<init>(Ljava/lang/String;Ljava/lang/String;Ljava/util/Map;)V,connect,address,encrypted,live,failureCode,failureMessage,setOnFailure,close' \
  --pool MediaHttp=connect \
  --pool 'MediaPlayer=setDataSource(Ljava/lang/String;)V,setDataSource(Landroid/content/Context;Landroid/net/Uri;Ljava/util/Map;)V'
