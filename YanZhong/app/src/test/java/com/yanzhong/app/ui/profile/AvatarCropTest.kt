package com.yanzhong.app.ui.profile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AvatarCropTest {
    @Test fun `方图不缩放时取整张`() {
        assertEquals(AvatarCropRect(0, 0, 1000), avatarCropRect(1000, 1000, 400f, 1f, 0f, 0f))
    }

    @Test fun `宽图不缩放时取居中方形`() {
        assertEquals(AvatarCropRect(500, 0, 1000), avatarCropRect(2000, 1000, 400f, 1f, 0f, 0f))
    }

    @Test fun `竖图不缩放时取居中方形`() {
        assertEquals(AvatarCropRect(0, 500, 1000), avatarCropRect(1000, 2000, 400f, 1f, 0f, 0f))
    }

    @Test fun `宽图平移被钳在图内`() {
        // 显示宽 800、取景框 400,最大平移 ±200;右移到底取左侧方形,左移到底取右侧方形
        assertEquals(AvatarCropRect(0, 0, 1000), avatarCropRect(2000, 1000, 400f, 1f, 9999f, 0f))
        assertEquals(AvatarCropRect(1000, 0, 1000), avatarCropRect(2000, 1000, 400f, 1f, -9999f, 0f))
    }

    @Test fun `方图不缩放时平移无效`() {
        assertEquals(AvatarCropRect(0, 0, 1000), avatarCropRect(1000, 1000, 400f, 1f, 500f, -500f))
    }

    @Test fun `放大两倍取中心四分之一`() {
        // 显示 1600x800,左/上各溢出 600/200,取景 500px
        assertEquals(AvatarCropRect(750, 250, 500), avatarCropRect(2000, 1000, 400f, 2f, 0f, 0f))
    }

    @Test fun `放大后取景框始终在图内`() {
        val cases = listOf(
            avatarCropRect(2000, 1000, 400f, 4f, 9999f, 9999f) to (2000 to 1000),
            avatarCropRect(2000, 1000, 400f, 4f, -9999f, -9999f) to (2000 to 1000),
            avatarCropRect(1000, 2000, 400f, 3f, 9999f, -9999f) to (1000 to 2000),
        )
        cases.forEach { (rect, dims) ->
            assertTrue(rect.x >= 0 && rect.y >= 0)
            assertTrue(rect.x + rect.size <= dims.first && rect.y + rect.size <= dims.second)
        }
        val a = avatarCropRect(2000, 1000, 400f, 4f, 9999f, 9999f)
        assertEquals(0, a.x); assertEquals(0, a.y); assertEquals(250, a.size)
        val b = avatarCropRect(2000, 1000, 400f, 4f, -9999f, -9999f)
        assertEquals(1750, b.x); assertEquals(750, b.y); assertEquals(250, b.size)
    }

    @Test fun `缩放超过上限按上限算`() {
        assertEquals(avatarCropRect(2000, 1000, 400f, 4f, 0f, 0f), avatarCropRect(2000, 1000, 400f, 9f, 0f, 0f))
    }
}
