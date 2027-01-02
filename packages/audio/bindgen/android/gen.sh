#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/audio main entry over `jni` of `lith:ffi`:
# 0 microphone permissions! Framework MediaPlayer, AudioManager focus, MediaSession, and MediaHttp.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'android/content/Context android/content/pm/PackageManager android/content/pm/ApplicationInfo android/content/pm/PackageItemInfo android/os/BaseBundle android/os/Bundle android/content/Intent android/content/IntentFilter android/content/BroadcastReceiver android/graphics/Bitmap android/graphics/BitmapFactory android/graphics/BitmapFactory$Options android/media/AudioAttributes android/media/AudioAttributes$Builder android/media/AudioFocusRequest android/media/AudioFocusRequest$Builder android/media/AudioManager android/media/AudioManager$OnAudioFocusChangeListener android/media/MediaDataSource android/media/MediaMetadata android/media/MediaMetadata$Builder android/media/MediaPlayer android/media/MediaPlayer$OnBufferingUpdateListener android/media/MediaPlayer$OnCompletionListener android/media/MediaPlayer$OnErrorListener android/media/MediaPlayer$OnPreparedListener android/media/session/MediaSession android/media/session/MediaSession$Callback android/media/session/PlaybackState android/media/session/PlaybackState$Builder android/net/Uri android/os/Handler android/os/Looper java/lang/Runnable java/util/HashMap java/util/AbstractMap java/util/Map lith/lapis/MediaHttp' -- \
  --roots 'Context,PackageManager,ApplicationInfo,PackageItemInfo,Bundle,Intent,IntentFilter,BitmapFactory,BitmapFactory$Options,AudioAttributes,AudioAttributes$Builder,AudioFocusRequest,AudioFocusRequest$Builder,AudioManager,AudioManager$OnAudioFocusChangeListener,MediaMetadata,MediaMetadata$Builder,MediaPlayer,MediaPlayer$OnBufferingUpdateListener,MediaPlayer$OnCompletionListener,MediaPlayer$OnPreparedListener,MediaSession,PlaybackState,PlaybackState$Builder,Uri,Handler,Looper,Runnable,HashMap,MediaHttp' \
  --members 'Context=getPackageManager,getPackageName,registerReceiver(Landroid/content/BroadcastReceiver;Landroid/content/IntentFilter;)Landroid/content/Intent;,unregisterReceiver' \
  --members 'PackageManager=GET_META_DATA,getApplicationInfo(Ljava/lang/String;I)Landroid/content/pm/ApplicationInfo;' \
  --members ApplicationInfo=- --members PackageItemInfo=metaData \
  --members Bundle=- --members 'BaseBundle=getString(Ljava/lang/String;)Ljava/lang/String;' \
  --members Intent=getAction \
  --members 'IntentFilter=<init>(Ljava/lang/String;)V' \
  --members BroadcastReceiver=- \
  --members Bitmap=- \
  --members 'BitmapFactory=decodeByteArray([BIILandroid/graphics/BitmapFactory$Options;)Landroid/graphics/Bitmap;' \
  --members 'BitmapFactory$Options=<init>()V,inJustDecodeBounds,inSampleSize,outWidth,outHeight' \
  --members AudioAttributes=USAGE_MEDIA,CONTENT_TYPE_MUSIC \
  --members 'AudioAttributes$Builder=<init>()V,setUsage,setContentType,build' \
  --members AudioFocusRequest=- \
  --members 'AudioFocusRequest$Builder=<init>(I)V,setAudioAttributes,setOnAudioFocusChangeListener(Landroid/media/AudioManager$OnAudioFocusChangeListener;Landroid/os/Handler;)Landroid/media/AudioFocusRequest$Builder;,build' \
  --members 'AudioManager=AUDIOFOCUS_GAIN,AUDIOFOCUS_LOSS,AUDIOFOCUS_LOSS_TRANSIENT,AUDIOFOCUS_REQUEST_GRANTED,ACTION_AUDIO_BECOMING_NOISY,requestAudioFocus(Landroid/media/AudioFocusRequest;)I,abandonAudioFocusRequest' \
  --members 'AudioManager$OnAudioFocusChangeListener'=onAudioFocusChange \
  --members MediaDataSource=- \
  --members MediaMetadata=METADATA_KEY_TITLE,METADATA_KEY_ARTIST,METADATA_KEY_ALBUM,METADATA_KEY_ALBUM_ART \
  --members 'MediaMetadata$Builder=<init>()V,putString,putBitmap,build' \
  --members 'MediaPlayer=<init>()V,setAudioAttributes,setDataSource(Ljava/lang/String;)V,setDataSource(Landroid/content/Context;Landroid/net/Uri;Ljava/util/Map;)V,setDataSource(Landroid/media/MediaDataSource;)V,prepareAsync,start,pause,seekTo(I)V,getCurrentPosition,getDuration,isPlaying,setNextMediaPlayer,release,setOnBufferingUpdateListener,setOnErrorListener,setOnCompletionListener,setOnPreparedListener' \
  --members 'MediaPlayer$OnBufferingUpdateListener'=onBufferingUpdate \
  --members 'MediaPlayer$OnCompletionListener'=onCompletion \
  --members 'MediaPlayer$OnErrorListener'=- \
  --members 'MediaPlayer$OnPreparedListener'=onPrepared \
  --members 'MediaSession=<init>(Landroid/content/Context;Ljava/lang/String;)V,setCallback(Landroid/media/session/MediaSession$Callback;Landroid/os/Handler;)V,setPlaybackState,setMetadata,setActive' \
  --members 'MediaSession$Callback'=- \
  --members PlaybackState=STATE_PLAYING,STATE_PAUSED,STATE_ERROR,PLAYBACK_POSITION_UNKNOWN,ACTION_PLAY,ACTION_PAUSE,ACTION_SEEK_TO,ACTION_SKIP_TO_NEXT,ACTION_SKIP_TO_PREVIOUS \
  --members 'PlaybackState$Builder=<init>()V,setActions,setState(IJF)Landroid/media/session/PlaybackState$Builder;,build' \
  --members Uri=parse,getScheme,getPath \
  --members 'Handler=<init>(Landroid/os/Looper;)V' \
  --members Looper=getMainLooper \
  --members Runnable=run \
  --members 'HashMap=<init>()V,put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;' \
  --members AbstractMap=- --members Map=- \
  --members 'MediaHttp=REFUSED,<init>(Ljava/lang/String;Ljava/lang/String;Ljava/util/Map;)V,connect,address,encrypted,live,failureCode,failureMessage,setOnFailure,close' \
  --pool MediaHttp=connect \
  --pool 'MediaPlayer=setDataSource(Ljava/lang/String;)V,setDataSource(Landroid/content/Context;Landroid/net/Uri;Ljava/util/Map;)V'
