package com.yanzhong.app.ui.mine

import com.yanzhong.app.data.stats.LearningProfile
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MinePresentationTest {
    @Test
    fun emptyProfileHidesInvestmentCard() {
        assertFalse(shouldShowLearningProfile(LearningProfile()))
    }

    @Test
    fun profileWithFocusShowsInvestmentCard() {
        assertTrue(shouldShowLearningProfile(LearningProfile(totalFocusMin = 25)))
    }
}
