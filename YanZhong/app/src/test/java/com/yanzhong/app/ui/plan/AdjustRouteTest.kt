package com.yanzhong.app.ui.plan

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 结构性变化路由(Plan B):服务端只带回 route/routeReason,客户端据此展示入口卡。
 * 这里锁住纯映射:按钮文案、卡片显隐与说明文案,l2 与旧服务端(null)一律不出现。
 */
class AdjustRouteTest {

    @Test
    fun routeLabelMaps() {
        assertEquals("去档案修改日期", routeActionLabel("profile_setup", "exam_date"))
        assertEquals("去确认章节掌握", routeActionLabel("brief_sheet", "mastered"))
    }

    @Test
    fun `档案路由按原因给不同按钮文案`() {
        assertEquals("去档案更新作息", routeActionLabel("profile_setup", "availability"))
        assertEquals("去档案更新科目", routeActionLabel("profile_setup", "subjects"))
        // 原因缺失/未知时回落到通用入口,保证 profile_setup 一定点得到
        assertEquals("去档案修改", routeActionLabel("profile_setup", null))
        assertEquals("去档案修改", routeActionLabel("profile_setup", "unknown_reason"))
    }

    @Test
    fun `l2与旧服务端不显示路由卡`() {
        assertFalse(shouldShowRouteCard(null))
        assertFalse(shouldShowRouteCard("l2"))
        assertTrue(shouldShowRouteCard("profile_setup"))
        assertTrue(shouldShowRouteCard("brief_sheet"))

        assertNull(routeActionLabel(null, null))
        assertNull(routeActionLabel("l2", "exam_date"))
        assertNull(routeActionLabel("something_else", null))
    }

    @Test
    fun `路由卡说明文案对应原因`() {
        assertTrue(routeCardText("profile_setup", "exam_date").orEmpty().contains("考试日期变了"))
        assertTrue(routeCardText("profile_setup", "availability").orEmpty().contains("作息"))
        assertTrue(routeCardText("profile_setup", "subjects").orEmpty().contains("科目"))
        assertTrue(routeCardText("profile_setup", null).orEmpty().contains("去档案"))
        assertTrue(routeCardText("brief_sheet", "mastered").orEmpty().contains("已掌握章节"))
        // 无卡片就没有文案,l2/旧服务端不要显示半截内容
        assertNull(routeCardText(null, "exam_date"))
        assertNull(routeCardText("l2", "mastered"))
    }

    @Test
    fun adjustResumePriority() {
        assertEquals("draft", adjustResumeAction(hasDraft = true, jobId = "job-1"))
        assertEquals("job", adjustResumeAction(hasDraft = false, jobId = "job-1"))
        assertEquals("chat", adjustResumeAction(hasDraft = false, jobId = null))
        assertEquals("chat", adjustResumeAction(hasDraft = false, jobId = ""))
    }

    @Test
    fun newRouteReasonsHaveCopy() {
        assertEquals("去档案更新固定占用", routeActionLabel("profile_setup", "commitment"))
        assertEquals("去口径调整目标", routeActionLabel("brief_sheet", "scope"))
        assertTrue(routeCardText("profile_setup", "commitment").orEmpty().contains("重新排方案"))
        assertTrue(routeCardText("brief_sheet", "scope").orEmpty().contains("重新排方案"))
    }

    @Test
    fun routeCardTitleSeparatesScopeFromMastered() {
        assertEquals("需要先调整计划目标", routeCardTitle("brief_sheet", "scope"))
        assertEquals("需要先确认章节口径", routeCardTitle("brief_sheet", "mastered"))
        assertEquals("需要先更新固定占用", routeCardTitle("profile_setup", "commitment"))
        assertEquals("需要先去档案修改", routeCardTitle("profile_setup", "availability"))
        assertNull(routeCardTitle(null, null))
        assertNull(routeCardTitle("l2", null))
    }

    @Test
    fun `调整会话生成中显示进度条不依赖done`() {
        // confirmBrief → startGeneration 之后仍是 CHATTING 且 done=false:进度条必须可见
        assertTrue(shouldShowChatGenerationStrip(InterviewPhase.CHATTING, generating = true, progress = 0))
        assertTrue(shouldShowChatGenerationStrip(InterviewPhase.CHATTING, generating = true, progress = 42))
        // 有进度就算「生成中」,避免恢复进度瞬间的空白
        assertTrue(shouldShowChatGenerationStrip(InterviewPhase.CHATTING, generating = false, progress = 10))
        // 空闲(CHATTING、不在生成):不显示
        assertFalse(shouldShowChatGenerationStrip(InterviewPhase.CHATTING, generating = false, progress = null))
        // 其它阶段不归这条规则管:草稿/成功各有自己的渲染
        assertFalse(shouldShowChatGenerationStrip(InterviewPhase.DRAFT, generating = false, progress = null))
        assertFalse(shouldShowChatGenerationStrip(InterviewPhase.SUCCESS, generating = false, progress = null))
    }
}