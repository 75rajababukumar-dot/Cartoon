package com.raja.cartoonstudio

import android.media.MediaPlayer
import android.net.Uri
import android.widget.MediaController
import android.widget.VideoView
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

val Purple = Color(0xFFB026FF)
val Blue = Color(0xFF00B7FF)
val Bg = Color(0xFF050508)
val CardBg = Color(0xFF0E0E18)
val ErrRed = Color(0xFFFF6B6B)

object Lang { var hi by mutableStateOf(true) }
fun t(h: String, e: String) = if (Lang.hi) h else e

@Composable
fun Header() {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Box(
            Modifier
                .size(64.dp)
                .clip(CircleShape)
                .background(Brush.linearGradient(listOf(Purple, Blue)))
                .border(2.dp, Color.White, CircleShape),
            contentAlignment = Alignment.Center
        ) { Text("🎬", fontSize = 30.sp) }
        Spacer(Modifier.width(12.dp))
        Column {
            Text("RAJA AI CARTOON STUDIO", color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.ExtraBold)
            Text("Developer: Raja babu kumar", color = Blue, fontSize = 12.sp)
        }
    }
}

@Composable
fun NeonCard(content: @Composable ColumnScope.() -> Unit) {
    val shape = RoundedCornerShape(16.dp)
    Column(
        Modifier
            .fillMaxWidth()
            .padding(vertical = 6.dp)
            .background(CardBg, shape)
            .border(2.dp, Brush.horizontalGradient(listOf(Purple, Blue)), shape)
            .padding(14.dp),
        content = content
    )
}

@Composable
fun NeonButton(text: String, enabled: Boolean = true, onClick: () -> Unit) {
    Button(
        onClick = onClick,
        enabled = enabled,
        colors = ButtonDefaults.buttonColors(
            containerColor = Purple, contentColor = Color.White,
            disabledContainerColor = Color(0xFF333344), disabledContentColor = Color.Gray
        ),
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier.padding(end = 8.dp, top = 4.dp)
    ) { Text(text) }
}

@Composable
fun Choice(text: String, selected: Boolean, onClick: () -> Unit) {
    val shape = RoundedCornerShape(20.dp)
    Box(
        Modifier
            .padding(end = 6.dp, bottom = 6.dp)
            .clip(shape)
            .background(if (selected) Purple else Color.Transparent)
            .border(1.5.dp, if (selected) Blue else Color(0xFF555566), shape)
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 7.dp)
    ) { Text(text, color = Color.White, fontSize = 14.sp) }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun Choices(items: List<Pair<String, String>>, sel: String, onSel: (String) -> Unit) {
    FlowRow { items.forEach { (id, label) -> Choice(label, id == sel) { onSel(id) } } }
}

@Composable
fun LabeledSlider(label: String, v: Float, range: ClosedFloatingPointRange<Float>, onChange: (Float) -> Unit) {
    Text(label + ": " + "%.2f".format(v), color = Color.White)
    androidx.compose.material3.Slider(value = v, onValueChange = onChange, valueRange = range)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun JobCard(kind: String, jobId: String, onClear: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var st by remember(jobId) { mutableStateOf<JSONObject?>(null) }
    var note by remember(jobId) { mutableStateOf("") }
    var tick by remember(jobId) { mutableIntStateOf(0) }
    var showPreview by remember(jobId) { mutableStateOf(false) }
    var playing by remember(jobId) { mutableStateOf(false) }
    val holder = remember(jobId) { arrayOfNulls<MediaPlayer>(1) }
    DisposableEffect(jobId) { onDispose { holder[0]?.release(); holder[0] = null } }

    LaunchedEffect(jobId, tick) {
        while (isActive) {
            val r = withContext(Dispatchers.IO) { runCatching { Api.status(jobId) } }
            val j = r.getOrNull()
            if (j != null) { st = j; note = "" } else note = r.exceptionOrNull()?.message ?: ""
            val s = j?.optString("state") ?: ""
            if (s == "done" || s == "failed" || s == "canceled") break
            if (j == null && note.contains("नहीं मिला")) break
            delay(2000)
        }
    }

    fun doAct(a: String) {
        scope.launch {
            val r = withContext(Dispatchers.IO) { runCatching { Api.act(jobId, a) } }
            note = r.exceptionOrNull()?.message ?: ""
            tick++
        }
    }

    val s = st
    val state = s?.optString("state") ?: ""
    val out = s?.optString("output") ?: ""
    val ext = if (out.contains('.')) out.substringAfterLast('.') else if (kind == "video") "mp4" else "mp3"

    NeonCard {
        Text(t("स्थिति", "Status") + ": " + (if (state.isEmpty()) "..." else state), color = Color.White, fontWeight = FontWeight.Bold)
        if (s != null) {
            val pct = s.optInt("percent")
            Spacer(Modifier.height(6.dp))
            LinearProgressIndicator(progress = { pct / 100f }, modifier = Modifier.fillMaxWidth(), color = Blue)
            Text("$pct%  ${s.optString("message")}", color = Color.LightGray)
            if (kind == "video") {
                val total = s.optInt("scenesTotal")
                val done = s.optInt("scenesDone")
                Text(
                    t("लोग: ", "People: ") + s.optInt("people") + "   " +
                        t("पूरे सीन: ", "Scenes done: ") + done + "/" + total + "   " +
                        t("बाकी: ", "Remaining: ") + (total - done),
                    color = Color.White
                )
            }
            if (state == "awaiting_approval") {
                Text(
                    t("वीडियो की लंबाई: ", "Video length: ") + (s.optDouble("duration") / 60).let { "%.1f".format(it) } + t(" मिनट", " min") +
                        "\n" + t("पूरे वीडियो का अनुमानित खर्च (Runway API): ", "Estimated cost for full video (Runway API): ") + "$" + s.optDouble("estUsd") +
                        "\n" + t("सिर्फ़ पहला सीन टेस्ट: ", "First-scene test only: ") + "$" + s.optDouble("estTestUsd"),
                    color = Color.White
                )
            }
            if (s.optInt("retries") > 0) Text(t("Auto-retry: ", "Auto-retries: ") + s.optInt("retries"), color = Color.LightGray)
            if (s.optString("error").isNotBlank()) Text(s.optString("error"), color = ErrRed)
            if (s.optString("suggestion").isNotBlank()) Text("AI: " + s.optString("suggestion"), color = Color.White)
        }
        if (note.isNotBlank()) Text(note, color = ErrRed)

        FlowRow {
            if (kind == "video" && state == "awaiting_approval") {
                NeonButton(t("पहला सीन टेस्ट करें", "Test first scene")) { doAct("approve?mode=test") }
                NeonButton(t("पूरा वीडियो बनाएँ (खर्च मंज़ूर)", "Create full video (approve cost)")) { doAct("approve?mode=full") }
            }
            if (kind == "video" && (state == "running" || state == "queued")) NeonButton(t("रोकें", "Pause")) { doAct("pause") }
            if (kind == "video" && (state == "paused" || state == "failed")) NeonButton(if (state == "failed") t("फिर कोशिश", "Retry") else t("जारी रखें", "Resume")) { doAct("resume") }
            if (state == "paused" && kind == "audio") NeonButton(t("जारी रखें", "Resume")) { doAct("resume") }
            if (state == "running" || state == "paused" || state == "queued" || state == "awaiting_approval") NeonButton(t("रद्द करें", "Cancel")) { doAct("cancel") }
            if (state == "done") {
                NeonButton(t("प्रीव्यू", "Preview")) {
                    if (kind == "video") showPreview = !showPreview
                    else {
                        if (playing) { holder[0]?.release(); holder[0] = null; playing = false }
                        else runCatching {
                            val mp = MediaPlayer()
                            mp.setDataSource(Api.previewUrl(jobId))
                            mp.setOnPreparedListener { it.start() }
                            mp.setOnCompletionListener { playing = false }
                            mp.prepareAsync()
                            holder[0] = mp
                            playing = true
                        }.onFailure { note = it.message ?: "" }
                    }
                }
                NeonButton(t("फोन में सेव", "Save to phone")) {
                    scope.launch {
                        note = "..."
                        val r = withContext(Dispatchers.IO) {
                            runCatching { Api.saveToDevice(ctx, jobId, kind == "video", ext, "RAJA_${System.currentTimeMillis()}.$ext") }
                        }
                        note = if (r.isSuccess) t("सेव हो गया ✓", "Saved ✓") else (r.exceptionOrNull()?.message ?: "error")
                    }
                }
            }
            if (state == "done" || state == "failed" || state == "canceled" || (s == null && note.isNotBlank())) {
                NeonButton(t("साफ़ करें", "Clear")) { onClear() }
            }
        }
        if (showPreview && kind == "video" && state == "done") {
            AndroidView(
                factory = { c ->
                    VideoView(c).apply {
                        val mc = MediaController(c)
                        mc.setAnchorView(this)
                        setMediaController(mc)
                        setVideoURI(Uri.parse(Api.previewUrl(jobId)))
                        start()
                    }
                },
                modifier = Modifier.fillMaxWidth().height(220.dp)
            )
        }
    }
}
