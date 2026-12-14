package com.raja.cartoonstudio

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Store.init(applicationContext)
        setContent { App() }
    }
}

@Composable
fun App() {
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = Purple, secondary = Blue, background = Bg, surface = Bg,
            onSurface = Color.White, onBackground = Color.White
        )
    ) {
        Surface(Modifier.fillMaxSize(), color = Bg) {
            var tab by remember { mutableIntStateOf(0) }
            Column(
                Modifier
                    .fillMaxSize()
                    .statusBarsPadding()
                    .verticalScroll(rememberScrollState())
                    .padding(16.dp)
            ) {
                Header()
                Spacer(Modifier.height(8.dp))
                Row {
                    Choice("🎬 " + t("वीडियो", "Video"), tab == 0) { tab = 0 }
                    Choice("🎵 " + t("गाना रीमिक्स", "Song Remix"), tab == 1) { tab = 1 }
                    Choice("⚙ " + t("सेटिंग्स", "Settings"), tab == 2) { tab = 2 }
                }
                when (tab) {
                    0 -> VideoScreen()
                    1 -> AudioScreen()
                    else -> SettingsScreen()
                }
                Spacer(Modifier.height(24.dp))
            }
        }
    }
}
