#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>

// Each operation returns its token exactly once, including on close. Data is
// borrowed for the call. A null format and no bytes mean end of scan.
typedef void (*CameraReply)(void *token, const char *error, const char *format, const uint8_t *bytes, size_t size);
bool lapis_camera_declared(void);
void *lapis_camera_create(void);
void lapis_camera_drop(void *camera);
void lapis_camera_start(void *camera, bool user, void *token, CameraReply reply);
void lapis_camera_close(void *camera, void *token, CameraReply reply);
void lapis_camera_capture(void *camera, void *token, CameraReply reply);
void lapis_camera_read(void *camera, const char *const *formats, size_t count, void *token, CameraReply reply);
void lapis_camera_stop(void *camera);
bool lapis_camera_failed(void *camera);
void lapis_camera_formats(void *camera, void *context, void (*add)(void *, const char *));
uint32_t lapis_camera_attach(void *camera, uint32_t ticket, void *layer);
void lapis_camera_detach(void *camera, uint32_t ticket);
