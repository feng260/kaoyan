package com.yanzhong.app.ui.plan

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 85% 建议强度提示:只提示、不硬拦;零容量日不提示。 */
class AdjustmentImpactTest {

    @Test
    fun advisoryAppearsOnlyAboveEightyFivePercent() {
        assertEquals("超过建议强度(85%)", overloadAdvisory(loadMinutes = 86, capacityMinutes = 100))
        assertNull(overloadAdvisory(loadMinutes = 85, capacityMinutes = 100))
        assertNull(overloadAdvisory(loadMinutes = 80, capacityMinutes = 0))
    }
}
