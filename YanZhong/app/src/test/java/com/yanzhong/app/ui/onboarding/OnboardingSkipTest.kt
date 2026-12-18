package com.yanzhong.app.ui.onboarding

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 「跳过首次问卷」的账号归属判断。
 *
 * 跳过是记在本机的体验偏好,不是账号事实:同一台设备换人登录时,
 * 不能因为上一位用户跳过过,就把新用户的问卷藏起来。
 */
class OnboardingSkipTest {

    @Test
    fun `同一账号跳过过就不再拦截`() {
        assertTrue(isSurveySkipped(skippedAccount = "alice", currentAccount = "alice"))
    }

    @Test
    fun `换账号登录不继承上一位的跳过`() {
        assertFalse(isSurveySkipped(skippedAccount = "alice", currentAccount = "bob"))
    }

    @Test
    fun `本机没有跳过记录时按没跳过处理`() {
        assertFalse(isSurveySkipped(skippedAccount = null, currentAccount = "alice"))
        assertFalse(isSurveySkipped(skippedAccount = "", currentAccount = "alice"))
        assertFalse(isSurveySkipped(skippedAccount = "  ", currentAccount = "alice"))
    }

    @Test
    fun `读不到当前账号时按没跳过处理`() {
        assertFalse(isSurveySkipped(skippedAccount = "alice", currentAccount = null))
        assertFalse(isSurveySkipped(skippedAccount = "alice", currentAccount = ""))
    }
}
