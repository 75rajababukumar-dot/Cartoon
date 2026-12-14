package com.raja.cartoonstudio

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun VideoScreen() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var uri by remember { mutableStateOf<Uri?>(null) }
    var style by remember { mutableStateOf("realistic") }
    var res by remember { mutableStateOf("1080") }
    var up by remember { mutableStateOf<Float?>(null) }
    var err by remember { mutableStateOf("") }
    var job by remember { mutableStateOf(Store.videoJob) }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { u -> if (u != null) uri = u }

    NeonCard {
        Text(t("पूरा वीडियो → 3D कार्टून (16:9, MP4)", "Full video → 3D cartoon (16:9, MP4)"), color = Color.White)
        Spacer(Modifier.height(6.dp))
        NeonButton(t("वीडियो चुनें", "Choose video")) { pick.launch(arrayOf("video/*")) }
        uri?.let { Text(Api.displayName(ctx, it), color = Blue) }
        Spacer(Modifier.height(6.dp))
        Text(t("स्टाइल", "Style"), color = Color.White)
        Choices(
            listOf(
                "realistic" to t("रियलिस्टिक 3D", "Realistic 3D"),
                "indian" to t("इंडियन 3D", "Indian 3D"),
                "family" to t("फैमिली-फ्रेंडली", "Family-friendly"),
                "comedy" to t("कॉमेडी 3D", "Comedy 3D"),
                "village" to t("गाँव कार्टून", "Village"),
                "cinematic" to t("सिनेमैटिक 3D", "Cinematic 3D")
            ), style
        ) { style = it }
        Text(t("क्वालिटी", "Quality"), color = Color.White)
        Choices(listOf("1080" to "1920×1080 Full HD", "720" to "1280×720 HD"), res) { res = it }
        val u = up
        if (u != null) {
            Text(t("अपलोड: ", "Upload: ") + (u * 100).toInt() + "%", color = Color.White)
            LinearProgressIndicator(progress = { u }, modifier = Modifier.fillMaxWidth(), color = Blue)
        }
        if (err.isNotBlank()) Text(err, color = ErrRed)
        NeonButton(t("कन्वर्ट शुरू करें", "Start conversion"), enabled = uri != null && up == null && job.isEmpty()) {
            val pickedUri = uri!!
            err = ""
            up = 0f
            scope.launch(Dispatchers.IO) {
                try {
                    val id = Api.createVideo(ctx, pickedUri, style, res) { p -> up = p }
                    Store.videoJob = id
                    job = id
                    uri = null
                } catch (e: Exception) {
                    err = e.message ?: "error"
                }
                up = null
            }
        }
    }
    if (job.isNotEmpty()) {
        JobCard("video", job) { Store.videoJob = ""; job = "" }
    }
}

data class Preset(val tempo: Float, val bass: Float, val low: Float, val mid: Float, val high: Float, val reverb: Float, val tape: Boolean)

val presets = mapOf(
    "dj" to Preset(1.08f, 6f, 2f, 0f, 2f, 0.1f, false),
    "bass" to Preset(1f, 12f, 4f, 0f, 0f, 0f, false),
    "bhojpuri" to Preset(1.12f, 10f, 3f, 1f, 3f, 0.1f, false),
    "dance" to Preset(1.1f, 5f, 2f, 0f, 3f, 0.15f, false),
    "slow" to Preset(0.85f, 3f, 2f, 0f, -1f, 0.6f, true),
    "lofi" to Preset(0.93f, 2f, 2f, -1f, -4f, 0.2f, true),
    "custom" to Preset(1f, 0f, 0f, 0f, 0f, 0f, false)
)

@Composable
fun AudioScreen() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var uri by remember { mutableStateOf<Uri?>(null) }
    var preset by remember { mutableStateOf("dj") }
    var tempo by remember { mutableFloatStateOf(1.08f) }
    var bass by remember { mutableFloatStateOf(6f) }
    var low by remember { mutableFloatStateOf(2f) }
    var mid by remember { mutableFloatStateOf(0f) }
    var high by remember { mutableFloatStateOf(2f) }
    var reverb by remember { mutableFloatStateOf(0.1f) }
    var tape by remember { mutableStateOf(false) }
    var echo by remember { mutableStateOf(false) }
    var beat by remember { mutableStateOf("normal") }
    var format by remember { mutableStateOf("mp3") }
    var up by remember { mutableStateOf<Float?>(null) }
    var err by remember { mutableStateOf("") }
    var job by remember { mutableStateOf(Store.audioJob) }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { u -> if (u != null) uri = u }

    fun applyPreset(id: String) {
        val p = presets[id] ?: return
        preset = id; tempo = p.tempo; bass = p.bass; low = p.low; mid = p.mid; high = p.high; reverb = p.reverb; tape = p.tape
    }

    NeonCard {
        Text(t("AI गाना रीमिक्स (सिर्फ़ audio)", "AI Song Remix (audio only)"), color = Color.White)
        Text(
            t("सिर्फ़ वही audio रीमिक्स करें जिसके अधिकार आपके पास हैं। यह ऐप copyright नहीं हटाता।",
                "Remix only audio you own or have permission for. This app does not remove copyright."),
            color = Color.LightGray
        )
        Spacer(Modifier.height(6.dp))
        NeonButton(t("Audio चुनें (MP3/WAV/M4A/AAC)", "Choose audio (MP3/WAV/M4A/AAC)")) { pick.launch(arrayOf("audio/*")) }
        uri?.let { Text(Api.displayName(ctx, it), color = Blue) }
        Spacer(Modifier.height(6.dp))
        Choices(
            listOf(
                "dj" to "DJ Remix", "bass" to "Bass Remix", "bhojpuri" to "Bhojpuri DJ",
                "dance" to "Dance Remix", "slow" to "Slow + Reverb", "lofi" to "Lo-fi", "custom" to "Custom AI"
            ), preset
        ) { applyPreset(it) }
        Text(t("बीट", "Beat"), color = Color.White)
        Choices(listOf("soft" to "Soft", "normal" to "Normal", "heavy" to "Heavy"), beat) { beat = it }
        LabeledSlider(t("टेम्पो", "Tempo"), tempo, 0.6f..1.5f) { tempo = it }
        LabeledSlider(t("बास (dB)", "Bass (dB)"), bass, 0f..15f) { bass = it }
        LabeledSlider("EQ Low (dB)", low, -10f..10f) { low = it }
        LabeledSlider("EQ Mid (dB)", mid, -10f..10f) { mid = it }
        LabeledSlider("EQ High (dB)", high, -10f..10f) { high = it }
        LabeledSlider("Reverb", reverb, 0f..1f) { reverb = it }
        Row { Switch(checked = echo, onCheckedChange = { echo = it }); Spacer(Modifier.width(8.dp)); Text("Echo", color = Color.White) }
        Row { Switch(checked = tape, onCheckedChange = { tape = it }); Spacer(Modifier.width(8.dp)); Text(t("Pitch भी बदले (tape)", "Change pitch too (tape)"), color = Color.White) }
        Text(t("Export", "Export"), color = Color.White)
        Choices(listOf("mp3" to "MP3", "wav" to "WAV"), format) { format = it }
        val u = up
        if (u != null) {
            Text(t("अपलोड: ", "Upload: ") + (u * 100).toInt() + "%", color = Color.White)
            LinearProgressIndicator(progress = { u }, modifier = Modifier.fillMaxWidth(), color = Blue)
        }
        if (err.isNotBlank()) Text(err, color = ErrRed)
        NeonButton(t("रीमिक्स बनाएँ", "Create remix"), enabled = uri != null && up == null && job.isEmpty()) {
            val pickedUri = uri!!
            err = ""
            up = 0f
            val params = mapOf(
                "name" to Api.displayName(ctx, pickedUri), "preset" to preset,
                "tempo" to tempo.toString(), "bass" to bass.toString(),
                "low" to low.toString(), "mid" to mid.toString(), "high" to high.toString(),
                "reverb" to reverb.toString(), "echo" to (if (echo) "1" else "0"),
                "tape" to (if (tape) "1" else "0"), "beat" to beat, "format" to format
            )
            scope.launch(Dispatchers.IO) {
                try {
                    val id = Api.createAudio(ctx, pickedUri, params) { p -> up = p }
                    Store.audioJob = id
                    job = id
                    uri = null
                } catch (e: Exception) {
                    err = e.message ?: "error"
                }
                up = null
            }
        }
    }
    if (job.isNotEmpty()) {
        JobCard("audio", job) { Store.audioJob = ""; job = "" }
    }
}

@Composable
fun SettingsScreen() {
    val scope = rememberCoroutineScope()
    var server by remember { mutableStateOf(Store.server) }
    var token by remember { mutableStateOf(Store.token) }
    var key by remember { mutableStateOf("") }
    var show by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf("") }

    fun go(block: () -> String) {
        Store.server = server
        Store.token = token
        scope.launch {
            status = "..."
            status = withContext(Dispatchers.IO) {
                try { block() } catch (e: Exception) { "✗ " + (e.message ?: "error") }
            }
        }
    }

    NeonCard {
        Text(t("भाषा", "Language"), color = Color.White)
        Choices(listOf("hi" to "हिन्दी", "en" to "English"), if (Lang.hi) "hi" else "en") { Lang.hi = (it == "hi") }
    }
    NeonCard {
        Text("Backend Server", color = Color.White)
        OutlinedTextField(
            value = server, onValueChange = { server = it }, singleLine = true,
            label = { Text("Server URL (https://...)") }, modifier = Modifier.fillMaxWidth()
        )
        OutlinedTextField(
            value = token, onValueChange = { token = it }, singleLine = true,
            label = { Text("App Token") }, modifier = Modifier.fillMaxWidth()
        )
        NeonButton(t("सर्वर जाँचें", "Check server")) {
            go {
                val h = Api.health()
                "✓ Server OK | Gemini key: " + (if (h.optBoolean("gemini")) "saved" else "not saved") +
                    " | 3D engine: " + h.optString("engine")
            }
        }
    }
    NeonCard {
        Text("Gemini API Key", color = Color.White)
        OutlinedTextField(
            value = key, onValueChange = { key = it }, singleLine = true,
            label = { Text("Gemini API Key") }, modifier = Modifier.fillMaxWidth(),
            visualTransformation = if (show) VisualTransformation.None else PasswordVisualTransformation()
        )
        Row {
            NeonButton(if (show) t("छुपाएँ", "Hide") else t("दिखाएँ", "Show")) { show = !show }
            NeonButton(t("Key सेव", "Save key"), enabled = key.isNotBlank()) {
                go { Api.saveKey(key.trim()); key = ""; "✓ Key server पर सेव हो गई" }
            }
        }
        NeonButton(t("कनेक्शन टेस्ट", "Test connection")) {
            go { val r = Api.testKey(); "✓ Gemini connected (" + r.optString("model") + ")" }
        }
        Text("AI Status: $status", color = if (status.startsWith("✗")) ErrRed else Color.White)
    }
}
