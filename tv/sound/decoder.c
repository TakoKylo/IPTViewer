// FFmpeg's decoders for the sound of TV channels, for Sound.kt. Built by build.sh.
#include <jni.h>
#include <math.h>
#include <stdlib.h>
#include "libavcodec/avcodec.h"
#include "libavutil/common.h"

typedef struct {
  AVCodecContext *codec;
  AVPacket *packet;
  AVFrame *frame;
  int channels, rate; // as they were in the first sound; the output stays that way
} Decoder;

#define FN(type, name) JNIEXPORT type JNICALL Java_app_iptviewer_tv_SoundDecoder_##name

FN(void, close)(JNIEnv *env, jobject self, jlong handle) {
  Decoder *d = (Decoder *) handle;
  avcodec_free_context(&d->codec);
  av_packet_free(&d->packet);
  av_frame_free(&d->frame);
  free(d);
}

/** Returns 0 when it doesn't work. */
FN(jlong, open)(JNIEnv *env, jobject self, jstring name) {
  av_log_set_level(AV_LOG_QUIET);
  const char *text = (*env)->GetStringUTFChars(env, name, NULL);
  const AVCodec *codec = avcodec_find_decoder_by_name(text);
  (*env)->ReleaseStringUTFChars(env, name, text);
  Decoder *d = calloc(1, sizeof *d);
  if (!codec || !d) {
    free(d);
    return 0;
  }
  d->codec = avcodec_alloc_context3(codec);
  d->packet = av_packet_alloc();
  d->frame = av_frame_alloc();
  if (d->codec && d->packet && d->frame && avcodec_open2(d->codec, codec, NULL) >= 0) return (jlong) d;
  Java_app_iptviewer_tv_SoundDecoder_close(env, self, (jlong) d);
  return 0;
}

/** Forgets what came before, after a jump. */
FN(void, flush)(JNIEnv *env, jobject self, jlong handle) {
  avcodec_flush_buffers(((Decoder *) handle)->codec);
}

static int16_t sample(const AVFrame *f, int channel, int i) {
  const void *from = f->extended_data[channel];
  switch (f->format) {
    case AV_SAMPLE_FMT_FLTP: return av_clip_int16(lrintf(((const float *) from)[i] * 32768));
    case AV_SAMPLE_FMT_S32P: return ((const int32_t *) from)[i] >> 16;
    case AV_SAMPLE_FMT_S16P: return ((const int16_t *) from)[i];
    default: return 0;
  }
}

/** Decodes size bytes. Returns how many bytes of 16-bit sound it put in out: 0 when the data was damaged. */
FN(jint, decode)(JNIEnv *env, jobject self, jlong handle, jobject in, jint size, jobject out, jint room) {
  Decoder *d = (Decoder *) handle;
  int16_t *to = (*env)->GetDirectBufferAddress(env, out);
  d->packet->data = (*env)->GetDirectBufferAddress(env, in);
  d->packet->size = size;
  if (avcodec_send_packet(d->codec, d->packet) < 0) return 0;
  int n = 0;
  while (avcodec_receive_frame(d->codec, d->frame) >= 0) {
    const AVFrame *f = d->frame;
    const int channels = f->ch_layout.nb_channels;
    if (!d->channels) {
      d->channels = channels;
      d->rate = f->sample_rate;
    }
    if (f->sample_rate != d->rate || (n + f->nb_samples * d->channels) * 2 > room) continue;
    for (int i = 0; i < f->nb_samples; i++) {
      for (int c = 0; c < d->channels; c++) to[n++] = sample(f, FFMIN(c, channels - 1), i);
    }
  }
  return n * 2;
}

FN(jint, channels)(JNIEnv *env, jobject self, jlong handle) {
  return ((Decoder *) handle)->channels;
}

FN(jint, rate)(JNIEnv *env, jobject self, jlong handle) {
  return ((Decoder *) handle)->rate;
}
