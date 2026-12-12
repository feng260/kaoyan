package com.yanzhong.app.ui.intro

import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.yanzhong.app.R
import com.yanzhong.app.ui.theme.AppMotion
import com.yanzhong.app.ui.theme.PrimaryButton
import kotlinx.coroutines.launch

/** 介绍页沿用插画自带的奶油底,深浅主题都按这一套走 */
private val Paper = Color(0xFFFDF8F2)
private val Ink = Color(0xFF3C3554)
private val InkSoft = Color(0xFF6E6588)

private data class IntroPage(
    @DrawableRes val image: Int,
    val title: String,
    val subtitle: String,
)

private val introPages = listOf(
    IntroPage(
        image = R.drawable.intro_1,
        title = "先把计划排明白",
        subtitle = "告诉日拱你要考什么、哪天考、每天能学多久。AI 和你聊几句,把目标拆成每天的任务。"
    ),
    IntroPage(
        image = R.drawable.intro_2,
        title = "每天照做就行",
        subtitle = "打开就是今天学什么;番茄钟一开,完成一项划掉一项。"
    ),
    IntroPage(
        image = R.drawable.intro_3,
        title = "学习时,手机只用来学习",
        subtitle = "学霸模式只放行白名单应用,严格模式把你留在专注页——管不住手也能坐得住。"
    ),
    IntroPage(
        image = R.drawable.intro_4,
        title = "看得见每一天的积累",
        subtitle = "今天、本周、累计学了多少,各科是否均衡,一点一点,攒成考前底气。"
    ),
)

/**
 * 首次使用介绍:四屏插画 + 顶部标题。只在本机第一次启动时出现,
 * 看完或跳过即写下 intro_seen,之后直接进同意门。
 *
 * 文案不写"欢迎使用"这类空话——每一屏都直接回答"这 App 到底帮我做什么"。
 */
@Composable
fun IntroScreen(onFinish: () -> Unit) {
    val pagerState = rememberPagerState(pageCount = { introPages.size })
    val scope = rememberCoroutineScope()
    val lastPage = pagerState.currentPage == introPages.lastIndex

    Box(
        Modifier
            .fillMaxSize()
            .background(Paper)
    ) {
        HorizontalPager(
            state = pagerState,
            modifier = Modifier.fillMaxSize(),
            key = { it }
        ) { index ->
            Image(
                painter = painterResource(introPages[index].image),
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize()
            )
        }

        // 顶部文案区:压在插画上三分之一的自带留白里,加一层奶油色渐隐保证小屏也读得清
        Box(
            Modifier
                .fillMaxWidth()
                .align(Alignment.TopCenter)
                .background(
                    Brush.verticalGradient(
                        listOf(Paper.copy(alpha = 0.92f), Paper.copy(alpha = 0.55f), Color.Transparent)
                    )
                )
                .statusBarsPadding()
                .padding(horizontal = 28.dp)
        ) {
            Column(Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 24.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        "${pagerState.currentPage + 1} / ${introPages.size}",
                        style = MaterialTheme.typography.labelMedium,
                        color = InkSoft
                    )
                    Spacer(Modifier.weight(1f))
                    TextButton(onClick = onFinish) {
                        Text(
                            "跳过",
                            style = MaterialTheme.typography.labelLarge,
                            color = InkSoft
                        )
                    }
                }
                Spacer(Modifier.height(4.dp))
                AnimatedContent(
                    targetState = pagerState.currentPage,
                    transitionSpec = {
                        fadeIn(tween(AppMotion.State, easing = AppMotion.EnterEasing)) togetherWith
                            fadeOut(tween(AppMotion.Tab))
                    },
                    label = "intro-copy"
                ) { current ->
                    Column {
                        Text(
                            introPages[current].title,
                            style = MaterialTheme.typography.headlineMedium,
                            color = Ink
                        )
                        Spacer(Modifier.height(8.dp))
                        Text(
                            introPages[current].subtitle,
                            style = MaterialTheme.typography.bodyMedium,
                            color = InkSoft
                        )
                    }
                }
            }
        }

        // 底部操作区:进度点 + 主按钮,始终单手可及
        Column(
            Modifier
                .fillMaxWidth()
                .align(Alignment.BottomCenter)
                .background(
                    Brush.verticalGradient(
                        listOf(Color.Transparent, Paper.copy(alpha = 0.88f), Paper)
                    )
                )
                .navigationBarsPadding()
                .padding(horizontal = 28.dp, vertical = 20.dp)
        ) {
            Row(
                Modifier.align(Alignment.CenterHorizontally),
                horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(6.dp)
            ) {
                repeat(introPages.size) { index ->
                    val active = index == pagerState.currentPage
                    val width by animateDpAsState(
                        targetValue = if (active) 20.dp else 6.dp,
                        animationSpec = tween(AppMotion.State),
                        label = "dot-width"
                    )
                    Box(
                        Modifier
                            .size(width = width, height = 6.dp)
                            .clip(CircleShape)
                            .background(
                                if (active) MaterialTheme.colorScheme.primary
                                else Ink.copy(alpha = 0.18f)
                            )
                    )
                }
            }
            Spacer(Modifier.height(16.dp))
            PrimaryButton(
                text = if (lastPage) "开始使用" else "下一步",
                onClick = {
                    if (lastPage) onFinish()
                    else scope.launch { pagerState.animateScrollToPage(pagerState.currentPage + 1) }
                }
            )
        }
    }
}

/**
 * 品牌启动页:晨光插画打底,居中一个"日拱"字标。
 * 只在冷启动时叠约 1 秒,期间下面的三道门已经在组合,不额外拖慢进入。
 */
@Composable
fun BrandSplash(modifier: Modifier = Modifier) {
    var entered by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { entered = true }
    val alpha by animateFloatAsState(
        targetValue = if (entered) 1f else 0f,
        animationSpec = tween(650),
        label = "splash-alpha"
    )
    Box(
        modifier
            .fillMaxSize()
            .background(Paper)
    ) {
        Image(
            painter = painterResource(R.drawable.brand_splash),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize()
        )
        Column(
            Modifier
                .align(Alignment.Center)
                .graphicsLayer { this.alpha = alpha },
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Text(
                "日拱",
                style = MaterialTheme.typography.displayMedium,
                color = Ink,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = 6.sp
            )
            Spacer(Modifier.height(10.dp))
            Text(
                "日拱一卒，功不唐捐",
                style = MaterialTheme.typography.bodyMedium,
                color = InkSoft,
                letterSpacing = 2.sp
            )
        }
    }
}
