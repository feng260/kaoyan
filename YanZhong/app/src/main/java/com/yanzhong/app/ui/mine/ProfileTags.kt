package com.yanzhong.app.ui.mine

import java.time.LocalDate

private val profileTagGroups = listOf(
    listOf("日拱一卒", "长期主义", "彼岸上岸"),
    listOf("脚踏实地", "心无旁骛", "功不唐捐"),
    listOf("慢慢来", "比较快", "都会来得及"),
    listOf("今日事", "今日毕", "更进一步"),
    listOf("山高路远", "步履不停", "未来可期"),
    listOf("默默扎根", "向上生长", "自有答案"),
    listOf("不弃微末", "久久为功", "终有所成"),
    listOf("心有所向", "素履以往", "何惧路长"),
    listOf("勤学不辍", "日有精进", "梦有回响"),
    listOf("但行好事", "莫问前程", "时间作证"),
    listOf("保持热爱", "奔赴山海", "一战成硕"),
    listOf("沉住气", "稳住心", "向前走"),
    listOf("每步都算数", "每天有进步", "坚持有回响"),
    listOf("不慌不忙", "闪闪发光", "稳稳上岸"),
    listOf("积跬步", "至千里", "铸辉煌"),
    listOf("此刻努力", "未来可期", "顶峰相见"),
)

internal fun motivationalTagsFor(date: LocalDate): List<String> {
    val index = Math.floorMod(date.toEpochDay(), profileTagGroups.size.toLong()).toInt()
    return profileTagGroups[index]
}
