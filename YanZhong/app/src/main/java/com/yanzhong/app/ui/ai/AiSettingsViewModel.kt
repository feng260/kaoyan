package com.yanzhong.app.ui.ai

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.yanzhong.app.data.remote.AiConfigResp
import com.yanzhong.app.data.remote.AiQuotaDto
import com.yanzhong.app.data.remote.ApiClient
import com.yanzhong.app.data.remote.ByokDto
import com.yanzhong.app.data.remote.ProviderDto
import com.yanzhong.app.data.remote.SaveKeyReq
import com.yanzhong.app.data.remote.ToggleKeyReq
import com.yanzhong.app.data.remote.apiErrorMessage
import com.yanzhong.app.ui.plan.deviceUtcOffsetMinutes
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class AiSettingsUiState(
    val loading: Boolean = true,
    val mode: String = "owner",
    val byokAvailable: Boolean = false,
    val byok: ByokDto? = null,
    val quota: AiQuotaDto = AiQuotaDto(),
    val planGenerateTokens: Long = 0,
    val providers: List<ProviderDto> = emptyList(),
    val selectedProviderId: String = "",
    val baseUrl: String = "",
    val model: String = "",
    val apiKey: String = "",
    val keyVisible: Boolean = false,
    val saving: Boolean = false,
    val checkingIn: Boolean = false,
    val message: String = "",
    val error: String = ""
)

class AiSettingsViewModel(app: Application) : AndroidViewModel(app) {

    private val _ui = MutableStateFlow(AiSettingsUiState())
    val ui: StateFlow<AiSettingsUiState> = _ui

    private fun apply(config: AiConfigResp) = _ui.update {
        it.copy(
            loading = false,
            mode = config.mode,
            byokAvailable = config.byokAvailable,
            byok = config.byok,
            quota = config.quota,
            planGenerateTokens = config.estimate.planGenerateTokens,
            providers = config.providers,
            error = ""
        )
    }

    fun refresh() {
        viewModelScope.launch {
            _ui.update { it.copy(loading = true, error = "") }
            runCatching { ApiClient.api().getAiConfig(deviceUtcOffsetMinutes(), "settings") }
                .fold(onSuccess = { apply(it) }, onFailure = { e ->
                    _ui.update { it.copy(loading = false, error = e.apiErrorMessage()) }
                })
        }
    }

    fun checkin() {
        // 签到送额度关闭时界面已隐藏按钮,这里再兜一层不发请求
        if (_ui.value.quota.checkinReward <= 0) return
        viewModelScope.launch {
            _ui.update { it.copy(checkingIn = true, message = "", error = "") }
            runCatching { ApiClient.api().checkin(deviceUtcOffsetMinutes()) }
                .fold(onSuccess = { resp ->
                    _ui.update {
                        it.copy(
                            checkingIn = false,
                            quota = it.quota.copy(balance = resp.balance, checkedInToday = true),
                            message = when {
                                resp.alreadyCheckedIn -> "今天已经签过到了"
                                resp.capped -> "余额已达上限,今天的额度没发下去"
                                else -> "签到成功,到账 ${AiQuotaFormat.tokens(resp.granted)}"
                            }
                        )
                    }
                }, onFailure = { e ->
                    _ui.update { it.copy(checkingIn = false, error = e.apiErrorMessage()) }
                })
        }
    }

    /** 选中厂商预设:自动填接口地址与第一个推荐模型;「自定义」保持用户输入 */
    fun selectProvider(id: String) {
        val provider = _ui.value.providers.firstOrNull { it.id == id }
        _ui.update {
            it.copy(
                selectedProviderId = id,
                baseUrl = if (provider == null || provider.id == "custom") it.baseUrl else provider.baseUrl,
                model = if (provider == null || provider.models.isEmpty()) it.model else provider.models.first()
            )
        }
    }

    fun updateBaseUrl(value: String) = _ui.update { it.copy(baseUrl = value) }
    fun updateModel(value: String) = _ui.update { it.copy(model = value) }
    fun updateApiKey(value: String) = _ui.update { it.copy(apiKey = value) }
    fun toggleKeyVisible() = _ui.update { it.copy(keyVisible = !it.keyVisible) }
    fun dismissMessage() = _ui.update { it.copy(message = "", error = "") }

    /** 切换模式:已有 Key 时只调开关,没有 Key 时提示先保存 */
    fun setMode(useByok: Boolean) {
        val current = _ui.value
        // 初次加载还没回来就点:先不动作,免得用默认值误报「请先保存 Key」
        if (current.loading) return
        if (useByok && !current.byokAvailable) {
            _ui.update { it.copy(error = "服务端还没开启自带 Key 功能") }
            return
        }
        if (useByok && current.byok == null) {
            _ui.update { it.copy(error = "请先在下方填写并保存自己的 API Key") }
            return
        }
        if ((current.mode == "byok") == useByok) return
        viewModelScope.launch {
            runCatching { ApiClient.api().toggleLlmKey(ToggleKeyReq(useByok)) }
                .fold(onSuccess = { resp ->
                    _ui.update { it.copy(mode = if (useByok) "byok" else "owner", byok = resp.byok, error = "") }
                }, onFailure = { e ->
                    _ui.update { it.copy(error = e.apiErrorMessage()) }
                })
        }
    }

    fun saveKey() {
        val current = _ui.value
        if (current.baseUrl.isBlank() || current.model.isBlank() || current.apiKey.isBlank()) {
            _ui.update { it.copy(error = "接口地址、模型名和 API Key 都要填") }
            return
        }
        viewModelScope.launch {
            _ui.update { it.copy(saving = true, message = "", error = "") }
            runCatching {
                ApiClient.api().saveLlmKey(SaveKeyReq(current.baseUrl.trim(), current.model.trim(), current.apiKey.trim()))
            }.fold(onSuccess = { resp ->
                _ui.update {
                    it.copy(saving = false, mode = "byok", byok = resp.byok, apiKey = "", message = "已保存,现在用的是你自己的 Key")
                }
            }, onFailure = { e ->
                _ui.update { it.copy(saving = false, error = e.apiErrorMessage()) }
            })
        }
    }

    fun deleteKey() {
        viewModelScope.launch {
            runCatching { ApiClient.api().deleteLlmKey() }
                .fold(onSuccess = {
                    _ui.update { it.copy(mode = "owner", byok = null, apiKey = "", message = "已删除你的 Key") }
                }, onFailure = { e ->
                    _ui.update { it.copy(error = e.apiErrorMessage()) }
                })
        }
    }
}
