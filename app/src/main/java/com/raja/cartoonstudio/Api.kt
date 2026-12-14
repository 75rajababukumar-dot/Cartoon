package com.raja.cartoonstudio

import android.content.ContentValues
import android.content.Context
import android.content.SharedPreferences
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.BufferedSink
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

object Store {
    private lateinit var sp: SharedPreferences
    fun init(c: Context) { sp = c.getSharedPreferences("raja", Context.MODE_PRIVATE) }
    private fun get(k: String) = sp.getString(k, "") ?: ""
    private fun put(k: String, v: String) = sp.edit().putString(k, v).apply()
    var server: String
        get() = get("server")
        set(v) = put("server", v.trim())
    var token: String
        get() = get("token")
        set(v) = put("token", v.trim())
    var videoJob: String
        get() = get("vjob")
        set(v) = put("vjob", v)
    var audioJob: String
        get() = get("ajob")
        set(v) = put("ajob", v)
}

private class UriBody(
    private val ctx: Context,
    private val uri: Uri,
    private val mime: String,
    private val size: Long,
    private val onProgress: (Float) -> Unit
) : RequestBody() {
    override fun contentType() = mime.toMediaType()
    override fun contentLength() = size
    override fun writeTo(sink: BufferedSink) {
        val ins = ctx.contentResolver.openInputStream(uri) ?: throw IOException("File खुल नहीं रही")
        ins.use { input ->
            val buf = ByteArray(64 * 1024)
            var sent = 0L
            var last = 0f
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                sink.write(buf, 0, n)
                sent += n
                if (size > 0) {
                    val p = sent.toFloat() / size
                    if (p - last >= 0.005f) { last = p; onProgress(p) }
                }
            }
        }
    }
}

object Api {
    private val http = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(0, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .callTimeout(0, TimeUnit.SECONDS)
        .build()

    private fun url(p: String): String {
        val s = Store.server
        if (!s.startsWith("http")) throw IOException("पहले Settings में Server URL डालें")
        return s.trimEnd('/') + p
    }

    private fun exec(b: Request.Builder): JSONObject {
        val req = b.header("x-app-token", Store.token).build()
        http.newCall(req).execute().use { r ->
            val txt = r.body?.string().orEmpty()
            if (!r.isSuccessful) {
                val m = runCatching { JSONObject(txt).optString("error") }.getOrNull()
                throw IOException(if (m.isNullOrBlank()) "HTTP ${r.code}" else m)
            }
            return if (txt.isBlank()) JSONObject() else JSONObject(txt)
        }
    }

    fun displayName(ctx: Context, uri: Uri): String {
        ctx.contentResolver.query(uri, null, null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val i = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (i >= 0) return c.getString(i) ?: "file"
            }
        }
        return "file"
    }

    private fun sizeOf(ctx: Context, uri: Uri): Long {
        ctx.contentResolver.query(uri, null, null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val i = c.getColumnIndex(OpenableColumns.SIZE)
                if (i >= 0 && !c.isNull(i)) return c.getLong(i)
            }
        }
        return -1L
    }

    private fun upload(ctx: Context, uri: Uri, path: String, mime: String, onProgress: (Float) -> Unit): String {
        val body = UriBody(ctx, uri, mime, sizeOf(ctx, uri), onProgress)
        return exec(Request.Builder().url(url(path)).post(body)).getString("jobId")
    }

    fun createVideo(ctx: Context, uri: Uri, style: String, res: String, onProgress: (Float) -> Unit): String {
        val q = "name=${Uri.encode(displayName(ctx, uri))}&style=$style&res=$res"
        return upload(ctx, uri, "/api/video/jobs?$q", "video/*", onProgress)
    }

    fun createAudio(ctx: Context, uri: Uri, params: Map<String, String>, onProgress: (Float) -> Unit): String {
        val q = params.entries.joinToString("&") { "${it.key}=${Uri.encode(it.value)}" }
        return upload(ctx, uri, "/api/audio/jobs?$q", "audio/*", onProgress)
    }

    fun status(id: String) = exec(Request.Builder().url(url("/api/jobs/$id")).get())
    fun act(id: String, a: String) = exec(Request.Builder().url(url("/api/jobs/$id/$a")).post("".toRequestBody()))
    fun saveKey(k: String) = exec(
        Request.Builder().url(url("/api/settings/key"))
            .post(JSONObject().put("key", k).toString().toRequestBody("application/json".toMediaType()))
    )
    fun testKey() = exec(Request.Builder().url(url("/api/settings/test")).post("".toRequestBody()))
    fun health() = exec(Request.Builder().url(url("/api/health")).get())

    fun previewUrl(id: String) = url("/api/jobs/$id/download") + "?token=" + Uri.encode(Store.token)

    fun saveToDevice(ctx: Context, id: String, video: Boolean, ext: String, name: String) {
        val resolver = ctx.contentResolver
        val mime = when (ext) { "mp4" -> "video/mp4"; "wav" -> "audio/wav"; else -> "audio/mpeg" }
        val dir = (if (video) Environment.DIRECTORY_MOVIES else Environment.DIRECTORY_MUSIC) + "/RAJA AI CARTOON STUDIO"
        val cv = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, mime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, dir)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val coll = if (video) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
        val out = resolver.insert(coll, cv) ?: throw IOException("Gallery में फ़ाइल नहीं बन पाई")
        try {
            val req = Request.Builder().url(url("/api/jobs/$id/download")).header("x-app-token", Store.token).build()
            http.newCall(req).execute().use { r ->
                if (!r.isSuccessful) throw IOException("Download HTTP ${r.code}")
                val os = resolver.openOutputStream(out) ?: throw IOException("Save stream नहीं खुला")
                os.use { o -> r.body!!.byteStream().copyTo(o) }
            }
        } catch (e: Exception) {
            resolver.delete(out, null, null)
            throw e
        }
        val done = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
        resolver.update(out, done, null, null)
    }
}
