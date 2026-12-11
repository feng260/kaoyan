package com.yanzhong.app.ui.onboarding

import com.yanzhong.app.data.remote.ProfileReq
import java.time.LocalDate
import kotlinx.serialization.json.Json
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 法考双日期的建档逻辑测试。
 *
 * 两件事必须锁住:
 * 1. 客观题日只属于法考,且必须晚于今天、早于主观题日(与服务端 schema 同一套规则);
 * 2. 没填客观题日时 ProfileReq 不能把键编码成 null —— 服务端拒收 null,
 *    一个 400 会让整份档案存不上(encodeDefaults=true 下的坑)。
 */
class OnboardingCheckpointDateTest {

    // ---------------- 客观题日期校验 ----------------

    @Test
    fun checkpointOnlyForFakaoAndBeforeFinalExam() {
        assertNull(validateCheckpointDate("法考", "2027-10-20", "2027-09-20"))
        assertNotNull(validateCheckpointDate("法考", "2027-10-20", "2027-10-25"))
        assertNull(validateCheckpointDate("考研", "2027-12-20", ""))
    }

    @Test
    fun blankCheckpointIsOptionalForEveryTarget() {
        assertNull(validateCheckpointDate("法考", "2027-10-20", ""))
        assertNull(validateCheckpointDate("法考", "2027-10-20", "   "))
        assertNull(validateCheckpointDate("考研", "2027-12-20", "2027-09-20"))
    }

    @Test
    fun malformedDatesAreRejected() {
        assertNotNull(validateCheckpointDate("法考", "2027-10-20", "2027-09"))
        assertNotNull(validateCheckpointDate("法考", "2027/10/20", "2027-09-20"))
    }

    @Test
    fun checkpointMustBeAfterToday() {
        val yesterday = LocalDate.now().minusDays(1).toString()
        assertNotNull(validateCheckpointDate("法考", "2027-10-20", yesterday))
    }

    @Test
    fun checkpointMustBeStrictlyBeforeFinalExam() {
        assertNotNull(validateCheckpointDate("法考", "2099-10-20", "2099-10-20"))
    }

    // ---------------- ProfileReq 编码 ----------------

    private val encodeJson = Json { encodeDefaults = true }

    private fun req(checkpoint: String? = null, label: String? = null) = ProfileReq(
        targetType = "法考",
        examDate = "2027-10-20",
        studyWindows = listOf("晚上"),
        foundation = "一般",
        weakSubjects = emptyList(),
        checkpointExamDate = checkpoint,
        checkpointExamLabel = label
    )

    @Test
    fun profileReqOmitsCheckpointKeysWhenUnset() {
        val encoded = encodeJson.encodeToString(ProfileReq.serializer(), req())
        // 主 Json 开了 encodeDefaults:若没标 EncodeDefault.NEVER,这里会变成 "checkpointExamDate":null
        assertFalse(encoded, encoded.contains("checkpointExamDate"))
        assertFalse(encoded, encoded.contains("checkpointExamLabel"))
        assertTrue(encoded, encoded.contains("\"examDate\":\"2027-10-20\""))
    }

    @Test
    fun profileReqSendsCheckpointWhenFilled() {
        val encoded = encodeJson.encodeToString(
            ProfileReq.serializer(),
            req(checkpoint = "2027-09-20", label = CHECKPOINT_EXAM_LABEL)
        )
        assertTrue(encoded, encoded.contains("\"checkpointExamDate\":\"2027-09-20\""))
        assertTrue(encoded, encoded.contains("\"checkpointExamLabel\":\"客观题\""))
    }

    @Test
    fun profileReqSendsExplicitClearAsEmptyStrings() {
        // 清除语义:服务端把精确空串当「用户清除」,缺键则是「保留旧值」。
        // EncodeDefault.NEVER 只省略与默认值(null)相同的值,空串必须真正发出去。
        val encoded = encodeJson.encodeToString(
            ProfileReq.serializer(),
            req(checkpoint = "", label = "")
        )
        assertTrue(encoded, encoded.contains("\"checkpointExamDate\":\"\""))
        assertTrue(encoded, encoded.contains("\"checkpointExamLabel\":\"\""))
    }
}