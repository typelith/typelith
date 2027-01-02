#!/usr/bin/env bash
# Regenerates src/gen/android.gen.ts of @lapisui/sensors over `jni` of `lith:ffi`:
# WindowManager / Display for orientations(), SensorManager / Sensor / SensorEvent / SensorEventListener
# and HandlerThread / Handler for accelerometer, gyroscope, attitude and step counter.
# See packages/bindgen-android/bindgen/gen-module.sh. Usage: gen.sh [<dest dir>]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); pkg=$here/../..
exec bash "$pkg/../bindgen-android/bindgen/gen-module.sh" --ffi --pkg "$pkg" ${1:+--dest "$1"} \
  --classes 'android/view/WindowManager android/view/Display android/hardware/SensorManager android/hardware/Sensor android/hardware/SensorEvent android/hardware/SensorEventListener android/os/HandlerThread java/lang/Thread android/os/Handler android/os/Looper' -- \
  --roots WindowManager,Display,SensorManager,Sensor,SensorEvent,SensorEventListener,HandlerThread,Handler \
  --members WindowManager=getDefaultDisplay \
  --members Display=getRotation,getWidth,getHeight \
  --members 'SensorManager=getDefaultSensor(I)Landroid/hardware/Sensor;,registerListener(Landroid/hardware/SensorEventListener;Landroid/hardware/Sensor;ILandroid/os/Handler;)Z,unregisterListener(Landroid/hardware/SensorEventListener;)V,SENSOR_DELAY_GAME,SENSOR_DELAY_NORMAL' \
  --members Sensor=getType,TYPE_ACCELEROMETER,TYPE_GYROSCOPE,TYPE_GAME_ROTATION_VECTOR,TYPE_ROTATION_VECTOR,TYPE_STEP_COUNTER \
  --members SensorEvent=timestamp,values \
  --members SensorEventListener=onSensorChanged,onAccuracyChanged \
  --members 'HandlerThread=<init>(Ljava/lang/String;)V,getLooper' \
  --members 'Thread=setDaemon,start' \
  --members 'Handler=<init>(Landroid/os/Looper;)V' \
  --members Looper=- \
  --pool 'SensorManager=registerListener(Landroid/hardware/SensorEventListener;Landroid/hardware/Sensor;ILandroid/os/Handler;)Z,unregisterListener(Landroid/hardware/SensorEventListener;)V' \
  --pool HandlerThread=getLooper
