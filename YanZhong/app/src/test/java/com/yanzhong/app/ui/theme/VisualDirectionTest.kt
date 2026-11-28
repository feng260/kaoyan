package com.yanzhong.app.ui.theme

import androidx.compose.ui.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Test

class VisualDirectionTest {
    @Test
    fun quietImmersiveDirectionUsesMutedIndigoBrandPalette() {
        assertEquals(Color(0xFF57508E), BrandPrimary)
        assertEquals(Color(0xFFB9B4D6), BrandPrimaryDark)
        assertEquals(listOf(Color(0xFF323554), Color(0xFF7269A2)), BrandGradient)
    }

    @Test
    fun quietImmersiveDirectionUsesLowLuminanceDarkSurfaces() {
        assertEquals(Color(0xFF12131F), DarkBackground)
        assertEquals(Color(0xFF1B1C2C), DarkSurface)
        assertEquals(Color(0xFF252638), DarkSurfaceVariant)
    }
}
