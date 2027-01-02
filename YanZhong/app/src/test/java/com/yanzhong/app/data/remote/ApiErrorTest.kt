package com.yanzhong.app.data.remote

import java.net.SocketTimeoutException
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.HttpException
import retrofit2.Response

class ApiErrorTest {

    @Test
    fun serverEnvelopeMessageIsShownVerbatim() {
        val error = httpError(401, """{"error":"INVALID_CREDENTIALS","message":"用户名或密码错误"}""")

        assertEquals("用户名或密码错误", error.apiErrorMessage())
    }

    @Test
    fun unauthorizedWithoutEnvelopeUsesCallerFallback() {
        val error = httpError(401, "")

        assertEquals("用户名或密码错误", error.apiErrorMessage(unauthorized = "用户名或密码错误"))
    }

    @Test
    fun malformedBodyNeverLeaksRawResponse() {
        val error = httpError(500, """{"oops":""")

        assertEquals("服务端暂时不可用(500)", error.apiErrorMessage())
    }

    @Test
    fun timeoutMapsToActionableMessage() {
        assertEquals("连接超时，请检查服务器地址和网络", SocketTimeoutException().apiErrorMessage())
    }

    @Test
    fun retryAfterIsParsedFromRateLimitedResponse() {
        val error = httpErrorWithHeaders(429, """{"error":"RATE_LIMITED","message":"刚发过验证码,请 60 秒后再试"}""", "30")

        assertEquals(30, error.retryAfterSeconds())
        assertEquals("刚发过验证码,请 60 秒后再试", error.apiErrorMessage())
    }

    @Test
    fun retryAfterIsNullWithoutHeader() {
        assertNull(httpError(429, "").retryAfterSeconds())
    }

    @Test
    fun retryAfterIsNullForInvalidValue() {
        assertNull(httpErrorWithHeaders(429, "", "soon").retryAfterSeconds())
    }

    @Test
    fun retryAfterIsNullForNonHttpErrors() {
        assertNull(SocketTimeoutException().retryAfterSeconds())
    }

    @Test
    fun parseErrorCodeReadsEnvelopeError() {
        assertEquals(
            "AI_QUOTA_EXCEEDED",
            parseErrorCode("""{"error":"AI_QUOTA_EXCEEDED","message":"免费额度已用完"}""")
        )
    }

    @Test
    fun parseErrorCodeReturnsNullForMalformedOrMissingError() {
        assertNull(parseErrorCode(null))
        assertNull(parseErrorCode(""))
        assertNull(parseErrorCode("""{"oops":"""))
        assertNull(parseErrorCode("""{"message":"只有 message 没有 error"}"""))
    }

    @Test
    fun lastApiErrorKeepsLatestCodeAndStatus() {
        LastApiError.clear()
        assertNull(LastApiError.code)
        LastApiError.record(402, "AI_QUOTA_EXCEEDED")
        LastApiError.record(400, "BYOK_VERIFY_FAILED")
        assertEquals("BYOK_VERIFY_FAILED", LastApiError.code)
        assertEquals(400, LastApiError.httpStatus)
        LastApiError.clear()
        assertNull(LastApiError.code)
        assertEquals(0, LastApiError.httpStatus)
        assertTrue(LastApiError.code == null)
    }

    private fun httpError(code: Int, body: String): HttpException =
        HttpException(
            Response.error<Unit>(
                code,
                body.toResponseBody("application/json".toMediaType())
            )
        )

    private fun httpErrorWithHeaders(code: Int, body: String, retryAfter: String): HttpException {
        val raw = okhttp3.Response.Builder()
            .code(code)
            .message("")
            .protocol(Protocol.HTTP_1_1)
            .request(Request.Builder().url("https://api.example.com/api/v1/auth/email/code").build())
            .header("Retry-After", retryAfter)
            .build()
        return HttpException(
            Response.error<Unit>(body.toResponseBody("application/json".toMediaType()), raw)
        )
    }
}
