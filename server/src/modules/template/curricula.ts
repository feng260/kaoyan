import { subjectPackFor } from '../planning/knowledge'
import type { ChapterKind } from '../planning/knowledge/types'
import { matchSubjectRule, type GoalStyle } from './goalStyles'

export interface TopicRef {
  title: string
  chapterId?: string
  chapterTitle?: string
  kind?: ChapterKind
}

export interface Curriculum {
  learn: TopicRef[]
  practice: TopicRef[]
  review: TopicRef[]
}

function cleanPrefix(title: string): string {
  // 例如「数据结构:线性表」→ 保留「线性表」，方便嵌进「数据结构精学：{topic}」模板时不重复科目名
  return title.replace(/^[^:：]{1,7}[:：]\s*/, '').trim() || title.trim()
}

function fromPackNodes(
  targetType: string,
  packName: string,
  predicate: (chapterId: string, title: string) => boolean,
  kind: ChapterKind,
  stripPrefix = true,
): TopicRef[] {
  const pack = subjectPackFor(targetType, packName)
  if (!pack) return []
  // 同章可能有多轮节点，learn 按声明顺序；practice/review 也是声明顺序
  const seen = new Set<string>()
  const out: TopicRef[] = []
  for (const node of pack.chapters) {
    if (node.kind !== kind || !predicate(node.chapter, node.title)) continue
    if (seen.has(node.id)) continue
    seen.add(node.id)
    out.push({
      title: stripPrefix ? cleanPrefix(node.title) : node.title,
      chapterId: node.chapter,
      chapterTitle: packTitleOf(pack, node.chapter),
      kind,
    })
  }
  return out
}

function packTitleOf(pack: NonNullable<ReturnType<typeof subjectPackFor>>, chapterId: string): string {
  const node = pack.chapters.find(n => n.chapter === chapterId)
  return node ? cleanPrefixOrFull(node.title) : chapterId
}

function cleanPrefixOrFull(title: string): string {
  return title.includes(':') || title.includes('：') ? title.trim() : title.trim()
}

function plainTopics(titles: string[]): TopicRef[] {
  return titles.map(title => ({ title }))
}

// ---------- 408 四科的细化小主题（补齐统考大纲常考但内容包 5 章合并掉的细分考点） ----------

const DS_LEARN_EXTRA = [
  'C语言指针与结构体（跨考代码基础）',
  '线性表的顺序与链式存储',
  '栈与队列的应用',
  '串与KMP模式匹配算法',
  '二叉树的性质与遍历',
  '线索二叉树、树与森林',
  '哈夫曼树与哈夫曼编码',
  '图的存储结构（邻接矩阵/邻接表）',
  '图的遍历与连通分量',
  '最小生成树与最短路径算法',
  '有向无环图：拓扑排序与关键路径',
  '折半查找、B树与B+树、散列表',
  '插入/交换/选择排序原理与对比',
  '归并排序与基数排序、外部排序概念',
]
const DS_PRACTICE_EXTRA = [
  '链表逆置、合并与环检测手写代码',
  '栈与队列综合应用代码题',
  '二叉树非递归遍历手写代码',
  '哈夫曼编码与树的路径长度计算',
  'DFS/BFS、最小生成树与最短路径手推',
  '拓扑排序序列与关键路径大题',
  '散列表冲突处理与ASL计算',
  '排序算法每趟结果模拟与稳定性判断',
]
const CO_LEARN_EXTRA = [
  '进制定点数与补码表示范围',
  '浮点数IEEE 754格式与规格化',
  '定点数加减与溢出判断',
  '主存储器扩展与芯片组织',
  '高速缓冲存储器Cache基本原理',
  'Cache三种地址映射方式',
  'Cache替换算法与写策略',
  '虚拟存储器：页式与TLB',
  '指令格式与扩展操作码',
  '数据寻址方式与有效地址计算',
  '指令执行周期与数据通路',
  '微程序控制器与硬布线对比',
  '指令流水线分类与性能指标',
  '流水线的结构/数据/控制冲突',
  '总线仲裁、总线带宽与IO方式',
]
const OS_LEARN_EXTRA = [
  '操作系统特征与内核态用户态',
  '中断与系统调用执行过程',
  '进程与线程对比及状态转换',
  '处理机调度算法（FCFS/SJF/RR/优先级）',
  '临界区互斥与软件硬件实现方法',
  '信号量机制与wait/signal操作',
  '经典同步问题：生产者消费者/读者写者',
  '死锁条件、预防与银行家算法',
  '分页与分段存储管理',
  '页面置换算法（OPT/FIFO/LRU/Clock）',
  '文件逻辑结构与物理结构',
  '目录管理与文件共享保护',
  'I/O控制方式与磁盘调度算法',
]
const CN_LEARN_EXTRA = [
  '网络分层模型与各层功能对比',
  '奈奎斯特准则与香农定理计算',
  '编码调制与多路复用技术',
  '组帧方法与CRC循环冗余校验',
  '流量控制与可靠传输协议（GBN/SR）',
  'CSMA/CD与CSMA/CA协议对比',
  '以太网帧格式与交换机自学习',
  'IPv4分类地址与CIDR表示',
  '子网划分与路由聚合计算',
  'IP数据报格式与分片重组',
  'ARP、DHCP与ICMP协议作用',
  '内部网关协议RIP与OSPF',
  'UDP与TCP报文段格式',
  'TCP三次握手与四次挥手状态变化',
  'TCP滑动窗口、流量与拥塞控制',
  'DNS解析过程与HTTP报文交互',
]

const ZILIAO_TOPICS = [
  '统计术语与材料结构：基期现期/增长量/增长率',
  '一般增长率与混合增长率计算',
  '增长量比较与年均增长量公式',
  '现期比重、基期比重与两期比重差',
  '平均数增长率与平均数增长量',
  '倍数与比值综合计算',
  '截位直除法与选项差距判断',
  '特殊分数转化法（百化分速算）',
  '文字型材料找数定位训练',
  '表格与图形材料综合限时训练',
]
const PANDUAN_TOPICS = [
  '图形推理：位置类（平移/旋转/翻转）',
  '图形推理：样式类（遍历/加减同异/黑白运算）',
  '图形推理：数量类（点/线/面/素/角）',
  '图形推理：属性类与一笔画特征图',
  '图形推理：空间重构（六面体/截面图）',
  '定义判断：主客体、条件与方式状语拆解',
  '类比推理：外延/内涵/语法/对应关系',
  '翻译推理：如果就/只有才与逆否定律',
  '真假推理：矛盾关系与反对关系',
  '加强论证：搭桥法与补充前提',
  '削弱论证：拆桥、否论点与因果倒置',
]
const YANYU_TOPICS = [
  '片段阅读：转折、因果与递进关联词定位重点',
  '片段阅读：总分总与并列行文脉络分析',
  '片段阅读：主题词筛选排除干扰项',
  '意图判断题：言外之意与对策优选',
  '细节理解题：偷换概念/绝对化/无中生有',
  '标题填入与态度观点题',
  '语句排序：首句判断与捆绑集团法',
  '语句衔接与下文推断题',
  '逻辑填空：解释类与转折递进对应关系',
  '逻辑填空：高频成语辨析与感情色彩',
]
const SHULIANG_TOPICS = [
  '代入排除法与奇偶、倍数特性',
  '方程法与不定方程求解技巧',
  '赋值法解决给比例求比例问题',
  '工程问题：合作完工与效率交替',
  '行程问题：相遇追及、环形跑道与流水行船',
  '经济利润问题：折扣、利润率与分段计费',
  '容斥原理：两集合与三集合标准公式',
  '排列组合：捆绑法、插空法与隔板法',
  '概率问题：古典概型与分类分步概率',
  '几何问题：三角形、圆与立体体积表面积',
]

const MINFA_DETAIL = [
  '民法概述、调整对象与基本原则',
  '民事法律关系与民事权利分类',
  '自然人：权利能力、行为能力与监护宣告',
  '法人与非法人组织的分类及责任',
  '民事法律行为：成立、生效与附条件期限',
  '无效、可撤销与效力待定民事法律行为',
  '代理制度：无权代理与表见代理',
  '诉讼时效：期间起算、中断与中止',
  '物权基本原则、物权变动与不动产登记',
  '所有权：共有、建筑物区分所有权与善意取得',
  '用益物权（土地承包/建设用地/地役权）',
  '担保物权：抵押、质押与留置',
  '债的发生原因与债的移转、保全（代位/撤销）',
  '合同的订立：要约、承诺与合同成立时间地点',
  '合同的履行、解除与违约责任',
  '保证合同与典型有名合同（买卖/租赁/借款）',
  '侵权责任归责原则与特殊侵权主体',
  '婚姻法与继承法核心考点',
]
const XINGFA_DETAIL = [
  '刑法基本原则、空间效力与时间效力',
  '犯罪概念、犯罪构成与阶层分析体系',
  '犯罪客体与客观方面：危害行为、因果关系',
  '犯罪主体：刑事责任年龄与精神障碍责任',
  '犯罪主观方面：直接/间接故意与过失区分',
  '正当防卫与特殊防卫、紧急避险',
  '犯罪未完成形态：预备、未遂、中止',
  '共同犯罪：主从犯认定、实行过限与承继共犯',
  '单位犯罪与罪数形态（想象竞合/牵连/吸收）',
  '刑罚体系：主刑、附加刑与死刑限制',
  '累犯、自首、坦白与立功制度',
  '数罪并罚规则与缓刑、减刑、假释',
  '危害公共安全罪重点罪名（危险驾驶/交通肇事）',
  '侵犯人身权利罪：故意杀人/伤害/强奸/绑架',
  '侵犯财产罪：抢劫/盗窃/诈骗/侵占/敲诈勒索区分',
  '贪污贿赂犯罪与渎职罪核心罪名',
]
const XINGSU_DETAIL = [
  '刑诉任务、基本原则与专门机关职权',
  '立案管辖与审判管辖（级别/地区/专门）',
  '回避制度的对象、理由与决定程序',
  '辩护制度：委托辩护时间、法律援助与辩护人权利',
  '刑事证据种类与证据规则（非法证据排除）',
  '强制措施：拘传、取保候审、监视居住对比',
  '拘留与逮捕的条件、程序与羁押期限',
  '附带民事诉讼与期间送达',
  '立案程序与侦查行为合法性',
  '审查起诉：不起诉种类与退回补充侦查',
  '第一审程序：普通程序、简易与速裁程序',
  '第二审程序：上诉不加刑原则与全面审查',
  '死刑复核程序与审判监督程序（再审）',
  '未成年人、缺席审判等特别程序与执行',
]
const MINSU_DETAIL = [
  '民诉基本原则与合议/回避/公开审判制度',
  '级别管辖、地域管辖与专属管辖',
  '协议管辖、管辖权异议与移送管辖',
  '当事人：共同诉讼、代表人诉讼与第三人',
  '诉讼代理人与民事权利义务承担',
  '证据种类、证明对象与证明责任分配',
  '举证时限、证据保全与法院调查取证',
  '期间送达、保全与先予执行',
  '一审普通程序：起诉受理、审理与撤诉缺席判决',
  '简易程序与小额诉讼程序',
  '第二审程序：审理范围、裁判方式与期限',
  '再审（审判监督）程序的启动与审理',
  '执行程序：执行依据、异议与参与分配',
]
const XINGZHENG_DETAIL = [
  '行政法基本原则与行政主体资格',
  '公务员制度：录用、考核、处分与交流',
  '抽象行政行为与行政立法权限',
  '具体行政行为概念与分类',
  '行政许可：设定权限、实施程序与监督检查',
  '行政处罚：种类、设定权限、程序与裁量',
  '行政强制：强制措施与强制执行的区分',
  '政府信息公开的范围与程序',
  '行政复议：受案范围、管辖与审理程序',
  '行政诉讼：受案范围与不予受理情形',
  '行政诉讼管辖、原告资格与被告确认',
  '行政诉讼证据规则与判决类型',
  '国家赔偿：行政赔偿与司法赔偿范围标准',
]
const SHANGFA_DETAIL = [
  '公司法总论：公司人格否认与章程效力',
  '有限责任公司设立条件与股东出资责任',
  '股东权利：知情权、分红权与代表诉讼',
  '公司组织机构：股东会、董事会表决规则',
  '股权转让、异议股东回购与增资减资',
  '股份有限公司与股份发行回购',
  '公司董监高义务与公司解散清算',
  '合伙企业法：普通合伙与有限合伙对比',
  '企业破产法：破产申请、管理人、债权申报与重整',
  '票据法基础：汇票本票支票与票据抗辩',
  '经济法：反垄断、反不正当竞争与消费者权益',
  '知识产权法：著作权、专利权与商标权取得保护',
]
const LILUN_DETAIL = [
  '法的概念本质与法的价值冲突位阶',
  '法的要素：法律规则逻辑结构与原则适用',
  '法的渊源与正式/非正式渊源效力',
  '法律关系、权利义务与法律责任',
  '立法体制、法律适用推理与法律解释方法',
  '法的演进、法系与法治理论核心',
  '宪法基本理论、宪法制定修改与监督',
  '国家基本制度：国体政体与基层群众自治',
  '公民基本权利义务详细解析',
  '国家机构：全国人大及常委会、国务院职权',
  '地方国家机关组织职权与选举制度',
  '中国法律史各朝代核心制度与法典沿革',
]
const SANGUO_DETAIL = [
  '国际公法主体、国家主权豁免与承认继承',
  '国际法上的领土、海洋法（领海/专属经济区）',
  '外交关系法与领事关系法特权豁免',
  '条约法：缔结程序、保留与条约效力',
  '国际争端解决与国际法院管辖',
  '冲突规范结构、连结点与准据法确定',
  '识别、反致、公共秩序保留与法律规避',
  '涉外民事能力、物权、合同侵权法律适用',
  '涉外婚姻家庭继承法律适用规则',
  '国际商事仲裁协议效力与裁决承认执行',
  '国际货物买卖术语（FOB/CIF等）与CISG公约',
  '国际货物运输保险与国际贸易支付（信用证）',
]

const XUEKE_PROFESSIONAL = [
  '导论与学科研究对象框架',
  '基础概念与核心术语辨析',
  '第一编/模块一核心理论精学',
  '第一编/模块二核心原理精学',
  '第二编/模块三核心理论精学',
  '第二编/模块四核心方法精学',
  '第三编/模块五核心理论精学',
  '第三编/模块六核心理论精学',
  '重点模型、公式或流程梳理',
  '跨章节综合联系与应用案例',
]

// ---------- 考研政治 / 数学 / 英语 细化主题库（避免只靠 8 个粗章节点循环） ----------

const KY_MATH_LEARN = [
  '函数、极限的定义与等价无穷小求极限',
  '函数连续性与间断点分类',
  '导数与微分定义、复合函数与隐函数求导',
  '参数方程求导、高阶导数与对数求导法',
  '微分中值定理（罗尔/拉格朗日/柯西）应用',
  '洛必达法则与泰勒公式求未定式极限',
  '函数单调性、极值、凹凸性与拐点判定',
  '渐近线、曲率与函数图形综合描绘',
  '不定积分换元法与分部积分法',
  '有理函数与三角函数不定积分技巧',
  '定积分性质、变限积分求导与牛顿-莱布尼茨公式',
  '反常积分敛散性判别与计算',
  '定积分应用：平面面积、旋转体体积与弧长',
  '一阶微分方程（可分离变量/齐次/一阶线性）',
  '二阶常系数线性微分方程通解与特解',
  '多元函数偏导数、全微分与复合求导链式法则',
  '多元隐函数求导与空间几何应用（数一）',
  '多元函数无条件极值与拉格朗日乘数法',
  '二重积分直角坐标与极坐标计算、交换积分次序',
  '三重积分与柱面球面坐标（数一）',
  '曲线积分与格林公式（数一）',
  '曲面积分与高斯公式、斯托克斯公式（数一）',
  '常数项级数敛散判别（正项/交错/绝对收敛）',
  '幂级数收敛半径、收敛域与和函数展开',
  '向量代数与空间解析几何：平面直线方程（数一）',
  '行列式的性质、展开定理与克拉默法则',
  '矩阵运算、逆矩阵求法与伴随矩阵性质',
  '初等变换、矩阵的秩与等价标准形',
  '向量组的线性相关性、极大无关组与秩',
  '齐次与非齐次线性方程组解的结构与通解',
  '特征值与特征向量的计算及性质',
  '相似矩阵判定与实对称矩阵正交对角化',
  '二次型化标准形（正交变换/配方法）与正定性',
  '随机事件关系、条件概率与全概率贝叶斯公式',
  '一维离散型与连续型随机变量分布（正态/二项/泊松）',
  '二维随机变量联合分布、边缘分布与独立性',
  '随机变量函数的分布与卷积公式',
  '数学期望、方差、协方差与相关系数计算',
  '切比雪夫不等式、大数定律与中心极限定理',
  '数理统计抽样分布（卡方/t/F）与常用统计量',
  '参数估计：矩估计法、最大似然估计与无偏性',
]
const KY_MATH_PRACTICE = [
  '极限计算综合限时练（等价无穷小+洛必达+泰勒选型）',
  '导数应用证明题：不等式证明与零点个数讨论',
  '中值定理辅助函数构造专题训练',
  '一元积分计算50题限时训练（提高积分手感）',
  '定积分几何应用综合题（面积体积旋转体表面积）',
  '微分方程与函数方程综合应用题',
  '多元函数极值与闭区域最值大题规范书写',
  '二重积分换序与对称性简化技巧专项',
  '数一专项：曲线曲面积分综合大题限时练',
  '级数敛散判别选择题与幂级数求和大题',
  '行列式特殊结构计算（爪型/三对角/范德蒙）',
  '矩阵秩的证明与含参矩阵逆/伴随综合题',
  '含参数线性方程组解的讨论与公共解问题',
  '相似对角化与实对称矩阵正交化大题全流程',
  '二次型正定判别与含参二次型大题',
  '概率论全概率/贝叶斯与二维分布边缘化综合题',
  '数字特征期望方差协方差计算限时专题',
  '最大似然估计与矩估计大题规范步骤训练',
  '选择填空基础题正确率专项（概念辨析与计算陷阱）',
  '历年真题高数解答题分专题限时组练',
]

const KY_ENG_LEARN = [
  '核心词根词缀串记与高频动词短语',
  '考研核心词熟词僻义辨析（一）',
  '考研核心词熟词僻义辨析（二）',
  '长难句：句子主干抓取与五大基本句型',
  '长难句：定语从句拆分、限定性与非限定性区别',
  '长难句：宾语/表语/同位语/主语从句识别',
  '长难句：状语从句九类逻辑关系与翻译顺序',
  '长难句：非谓语动词作后置定语与状语',
  '长难句：倒装、强调、省略与分隔结构识别',
  '阅读精读：细节题题干定位与同义替换识别',
  '阅读精读：主旨题（首尾段+转折后+中心词复现）',
  '阅读精读：推理判断题原文依据与干扰项排除',
  '阅读精读：观点态度题正负向词汇归纳',
  '阅读精读：词义猜测题上下文逻辑关系',
  '完形填空：句内与句间逻辑关系词（转折/因果/让步）',
  '完形填空：动词名词形容词辨析与固定搭配',
  '新题型：七选五逻辑衔接词与代词指代链',
  '新题型：排序题首尾句特征与时间线梳理',
  '新题型：多项对应与小标题匹配速读定位',
  '翻译：英译汉三步法（断句-找谓语-调语序）',
  '翻译：定语从句与被动语态汉译处理技巧',
  '写作：小作文书信（建议/邀请/感谢/投诉/道歉）格式与首段',
  '写作：小作文通知/备忘录/纪要格式与正文展开',
  '写作：大作文图画描述段与图表描述句型',
  '写作：大作文主体段因果/举例论证句式搭建',
  '写作：科技生活、教育文化、品质类话题语料积累',
]
const KY_ENG_PRACTICE = [
  '2005–2007 年阅读 Text 1–2 逐句精翻与选项分析',
  '2008–2010 年阅读 Text 1–2 逐句精翻与生词摘录',
  '2011–2013 年阅读 Text 3–4 精读与错题归因',
  '2014–2016 年阅读真题限时四篇组练（70 分钟）',
  '2017–2019 年阅读真题限时四篇组练（65 分钟）',
  '2020–2022 年阅读真题限时四篇组练（65 分钟）',
  '阅读错题按题型归类重做（细节/推理/主旨分开统计）',
  '近十年完形填空限时20分钟连刷与逻辑词总结',
  '近十年新题型三种题型轮换限时训练',
  '翻译真题精练：每天精翻 5 句并对照参考译文改语序',
  '小作文真题限时写（15 分钟写完建议信/邀请信各一篇）',
  '大作文真题限时写（30 分钟独立完成提纲+成文）',
  '作文写后自查：主谓一致、单复数、冠词与时态纠错',
  '同义替换词表整理（用真题阅读正确选项反推原文词）',
]

const KY_POL_LEARN = [
  '马原：哲学基本问题、唯物主义与唯心主义形态',
  '马原：物质与意识辩证关系、客观规律与主观能动性',
  '马原：辩证法联系与发展、对立统一规律（矛盾分析法）',
  '马原：量变质变规律与否定之否定规律',
  '马原：实践的本质与认识运动总规律（两次飞跃）',
  '马原：真理的客观性、绝对性与相对性、价值与价值观',
  '马原：社会存在与社会意识、生产力与生产关系',
  '马原：经济基础与上层建筑、人民群众创造历史',
  '马原：商品二因素、劳动二重性与价值规律',
  '马原：剩余价值生产（绝对/相对）、资本积累与有机构成',
  '马原：资本循环周转、社会再生产与剩余价值分割',
  '马原：垄断资本主义与当代资本主义新变化、科学社会主义',
  '毛中特：毛泽东思想形成发展与实事求是思想路线',
  '毛中特：新民主主义革命总路线、三大法宝与道路理论',
  '毛中特：社会主义改造理论与社会主义制度确立',
  '毛中特：社会主义建设道路初步探索的经验教训',
  '毛中特：邓小平理论、“三个代表”与科学发展观',
  '毛中特：新时代思想总论、主要矛盾变化与中国梦',
  '毛中特：新发展理念、构建新发展格局与高质量发展',
  '毛中特：全面深化改革总目标与高水平社会主义市场经济',
  '毛中特：全过程人民民主、全面依法治国与政治发展道路',
  '毛中特：文化自信自强、建设社会主义文化强国',
  '毛中特：保障和改善民生、共同富裕与社会治理现代化',
  '毛中特：生态文明建设（绿水青山就是金山银山）',
  '毛中特：总体国家安全观与国防军队现代化',
  '毛中特：中国特色大国外交与人类命运共同体',
  '毛中特：全面从严治党与党的自我革命',
  '史纲：鸦片战争与近代中国社会性质、主要矛盾和历史任务',
  '史纲：太平天国、洋务运动与戊戌维新（早期探索失败原因）',
  '史纲：辛亥革命与中华民国建立、旧民主主义革命终结',
  '史纲：新文化运动、五四运动与马克思主义广泛传播',
  '史纲：中国共产党成立与中国革命新局面',
  '史纲：国共合作与北伐战争、土地革命与农村包围城市道路',
  '史纲：遵义会议、长征胜利与抗日民族统一战线形成',
  '史纲：全民族抗战中流砥柱与抗日战争胜利意义',
  '史纲：重庆谈判、解放战争胜利与新民主主义革命基本胜利',
  '史纲：新中国成立、社会主义改造完成与建设探索曲折发展',
  '史纲：改革开放开启与中国特色社会主义道路开创发展',
  '思修与法基：人生观、理想信念与实现人生价值',
  '思修与法基：中国精神、爱国主义与改革创新',
  '思修与法基：社会主义核心价值观与公民道德建设',
  '思修与法基：社会主义法律特征、法治体系与法治道路',
  '思修与法基：宪法地位与公民基本权利义务、法律权利义务关系',
  '时政与当代世界经济政治：年度重大会议与领导人讲话要点',
]
const KY_POL_PRACTICE = [
  '马原唯物论与辩证法单选20题限时刷练',
  '马原认识论与唯物史观单选20题限时刷练',
  '马原政经计算题（剩余价值率/资本有机构成）专项突破',
  '马原多选题干扰项特征总结与20题精练',
  '毛中特新民主主义革命与社会主义建设理论真题',
  '毛中特新时代理论与“帽子题”对应关系默写',
  '史纲时间轴排序与会议文献对应选择题20题',
  '史纲周年纪念事件与历史意义多选题精练',
  '思修道德与法治选择题易混点对比训练',
  '形势与政策全年大事记刷题自测',
  '政治选择题套卷限时模拟（50分卷控制在40分钟内）',
  '主观题答题模板拆解：马原“原理+方法论+材料分析”三段式',
  '毛中特与史纲主观题材料关键词定位练习',
  '思修与当代主观题规范分点作答限时书写',
]

const SHENLUN_DETAIL_LIST = [
  '申论考情认知、评分标准与阅卷踩点规则',
  '材料阅读：首尾句、关联词、观点句与高频词定位要点',
  '材料阅读：合并同类项（同主体/同领域/同维度）技巧',
  '归纳概括题：概括问题与概括原因真题拆解',
  '归纳概括题：概括做法/举措与概括成效答题规范',
  '归纳概括题：概括变化与概括特点双问分层作答',
  '综合分析题：词句理解（解释含义→分析阐述→总结对策）',
  '综合分析题：观点评价（表态→论证理由→总结）',
  '综合分析题：启示分析与关系分析答题框架',
  '提出对策题：材料直接摘抄对策与经验做法改写',
  '提出对策题：根据问题/原因反推对策（补足主体与手段）',
  '贯彻执行题：讲话稿/发言稿/讲解稿格式与口语化语气',
  '贯彻执行题：通知/倡议书/公开信/短评格式规范',
  '贯彻执行题：调研报告/工作简报/情况汇报正文结构',
  '大作文立意：题干核心词拆解与材料主题映射',
  '大作文分论点：并列式与递进式分论点打磨（对称句式）',
  '大作文结构：开头三句话亮明观点、结尾升华回扣主题',
  '大作文论证段：分论点+理证（原因/影响）+例证+对策五步成段',
  '大作文素材库：基层治理、乡村振兴、科技创新、文化自信案例积累',
]

function filterMathByCategory(list: string[], subjectName: string, extrasMathCategory?: string): TopicRef[] {
  const isShuEr = /数二|数学二/.test(subjectName) || /数二|数学二/.test(String(extrasMathCategory ?? ''))
  const isShuSan = /数三|数学三/.test(subjectName) || /数三|数学三/.test(String(extrasMathCategory ?? ''))
  const kept = list.filter(title => {
    if (isShuEr && /级数|三重积分|曲线积分|曲面积分|空间解析几何|空间几何应用|随机|概率|数理统计|大数定律|切比雪夫/.test(title)) return false
    if (isShuSan && /三重积分|曲线积分|曲面积分|空间解析几何/.test(title)) return false
    // 数一不学数三专属也不必过滤；标题内标注「（数一）」的在数二/数三里已被上面规则剔除
    if (!isShuEr && !/数一/.test(subjectName) && !/数一/.test(String(extrasMathCategory ?? '')) && /（数一）/.test(title)) return false
    return true
  })
  return plainTopics(kept)
}

function moduleTagOf(title: string): string {
  const beforeColon = title.split(/[:：]/)[0].trim()
  if (beforeColon !== title && beforeColon.length <= 8) return beforeColon
  if (/行列式|矩阵|向量|线性方程|特征值|相似|二次型/.test(title)) return '线性代数'
  if (/随机|概率|数理统计|大数定律|切比雪夫|参数估计|数字特征|数学期望/.test(title)) return '概率论与数理统计'
  if (isMathLike(title)) return '高等数学'
  for (const tag of ['长难句', '阅读', '完形填空', '完形', '新题型', '翻译', '写作', '作文', '词汇', '核心词']) {
    if (title.includes(tag)) return tag === '完形填空' || tag === '核心词' || tag === '作文' ? (tag === '作文' ? '写作' : tag === '核心词' ? '词汇' : '完形') : tag
  }
  if (/归纳概括/.test(title)) return '归纳概括'
  if (/综合分析/.test(title)) return '综合分析'
  if (/提出对策/.test(title)) return '提出对策'
  if (/贯彻执行/.test(title)) return '贯彻执行'
  if (/大作文|申论大作文/.test(title)) return '申论大作文'
  return ''
}

function isMathLike(title: string): boolean {
  return /极限|连续|导数|微分|积分|渐近线|曲率|洛必达|泰勒|微分方程|无穷级数|幂级数|拉格朗日/.test(title)
}

function detailTopicsWithTag(titles: string[], kind: ChapterKind): TopicRef[] {
  return titles.map(title => {
    const tag = moduleTagOf(title)
    return tag ? { title, chapterTitle: tag, kind } : { title, kind }
  })
}

function packTopicsOrFallback(targetType: string, packName: string, kind: ChapterKind, fallback: string[], extraTitles?: string[]): TopicRef[] {

  const fromPack = fromPackNodes(targetType, packName, () => true, kind, true)
  const extra = extraTitles ? plainTopics(extraTitles) : []
  const merged = [...fromPack]
  for (const item of extra) {
    if (!merged.some(m => m.title === item.title) && item.title.length >= 3) merged.push(item)
  }
  return merged.length ? merged : plainTopics(fallback)
}

export function curriculumFor(targetType: string, subjectName: string, style: GoalStyle, extrasMathCategory?: string): Curriculum {
  const rule = matchSubjectRule(style, subjectName)
  const s = subjectName
  const isMath = /数学|高数/.test(s)
  const isEng = /英语/.test(s)

  // ---------- 考研 408 四科与总 408 ----------
  if (style.id === 'kaoyan-408') {
    if (/408|计算机综合|计算机基础综合/.test(s)) {
      return {
        learn: fromPackNodes('考研', '计算机 408', () => true, 'learn', false).map(item => ({
          ...item,
          title: item.title.includes(':') || item.title.includes('：') ? item.title : `综合：${item.title}`,
        })),
        practice: fromPackNodes('考研', '计算机 408', () => true, 'practice', false),
        review: fromPackNodes('考研', '计算机 408', () => true, 'review', false),
      }
    }
    if (/数据结构/.test(s)) {
      // 补 chapterId 关联到对应包章节
      const pack = subjectPackFor('考研', '408')
      const chFor = (idx: number) => {
        if (!pack) return undefined
        const chs = [...new Set(pack.chapters.map(c => c.chapter))].filter(c => c.startsWith('cs408.ds'))
        const ch = chs[Math.min(chs.length - 1, Math.floor(idx * chs.length / DS_LEARN_EXTRA.length))]
        return ch
      }
      const packNode = (ch: string | undefined, kind: ChapterKind) => {
        if (!ch || !pack) return {}
        const node = pack.chapters.find(n => n.chapter === ch && n.kind === kind) ?? pack.chapters.find(n => n.chapter === ch)
        return node ? { chapterId: ch, chapterTitle: node.title } : {}
      }
      return {
        learn: DS_LEARN_EXTRA.map((title, i) => ({ title, ...packNode(chFor(i), 'learn'), kind: 'learn' as const })),
        practice: DS_PRACTICE_EXTRA.map((title, i) => ({ title, ...packNode(chFor(Math.min(i * 2, DS_LEARN_EXTRA.length - 1)), 'practice'), kind: 'practice' as const })),
        review: DS_PRACTICE_EXTRA.map(title => ({ title: `${title}（错题重做）`, kind: 'review' as const })),
      }
    }
    if (/组成原理|计组/.test(s)) {
      const chs = ['cs408.coData', 'cs408.coData', 'cs408.coData', 'cs408.coData', 'cs408.coStorage', 'cs408.coStorage', 'cs408.coStorage', 'cs408.coStorage', 'cs408.coCpu', 'cs408.coCpu', 'cs408.coCpu', 'cs408.coCpu', 'cs408.coCpu', 'cs408.coCpu', 'cs408.coCpu']
      const pack = subjectPackFor('考研', '408')
      const chInfo = (ch: string) => {
        const node = pack?.chapters.find(n => n.chapter === ch && n.kind === 'learn')
        return node ? { chapterId: ch, chapterTitle: cleanPrefix(node.title), kind: 'learn' as const } : {}
      }
      return {
        learn: CO_LEARN_EXTRA.map((title, i) => ({ title, ...chInfo(chs[i] ?? 'cs408.coCpu') })),
        practice: plainTopics([
          '补码定点数加减与溢出判断计算', 'IEEE 754 浮点数与真值互换训练', '主存容量扩展芯片计算',
          'Cache 直接/全相联/组相联地址拆分大题', 'Cache 命中率与平均访问时间计算', '虚拟存储器页表与TLB访问计算',
          '有效地址与寻址方式综合计算', 'CPI、指令执行时间与 MIPS 计算', '指令流水线时空图绘制与吞吐率计算',
          '流水线数据冲突与控制冲突分析', '总线带宽与 IO 传输速率计算', '中断过程与 DMA 工作过程问答大题',
        ]),
        review: plainTopics(['计组公式速记与易混对比回炉', 'Cache 地址映射错题二刷', '流水线与 CPI 综合计算错题回炉', '计组真题大题限时精练', '数据表示与存储系统框架默写']),
      }
    }
    if (/操作系统/.test(s)) {
      const pack = subjectPackFor('考研', '408')
      const chs = ['cs408.osProcess', 'cs408.osProcess', 'cs408.osProcess', 'cs408.osProcess', 'cs408.osProcess', 'cs408.osProcess', 'cs408.osProcess', 'cs408.osProcess', 'cs408.osProcess', 'cs408.osMemory', 'cs408.osMemory', 'cs408.osMemory', 'cs408.osFile', 'cs408.osFile']
      return {
        learn: OS_LEARN_EXTRA.map((title, i) => {
          const node = pack?.chapters.find(n => n.chapter === chs[i] && n.kind === 'learn')
          return { title, ...(node ? { chapterId: chs[i], chapterTitle: cleanPrefix(node.title), kind: 'learn' as const } : {}) }
        }),
        practice: plainTopics([
          '调度算法（FCFS/SJF/RR）周转时间手算', 'PV 信号量基础同步代码编写', '生产者-消费者问题变式代码大题',
          '读者-写者与哲学家进餐代码大题', '死锁必要条件与银行家算法安全序列', '分页地址结构与逻辑物理地址换算',
          '快表 TLB 与页式存储有效访问时间计算', 'FIFO/LRU/Clock 页面置换缺页率模拟表', '多级反馈队列与动态分区分配大题',
          '文件目录结构与磁盘块号索引计算', '磁盘调度算法（SSTF/SCAN/C-SCAN）移道序列', '综合 PV 大题限时手写训练',
        ]),
        review: plainTopics(['OS 进程与内存易混概念表背诵', 'PV 信号量错题重做', '页面置换与银行家计算错题回炉', '操作系统真题大题限时套练', '文件与 I/O 子系统知识树默写']),
      }
    }
    if (/网络/.test(s)) {
      const pack = subjectPackFor('考研', '408')
      const chKeys = ['cs408.netLayer', 'cs408.netLayer', 'cs408.netLayer', 'cs408.netLink', 'cs408.netLink', 'cs408.netLink', 'cs408.netLink', 'cs408.netLink', 'cs408.netNetwork', 'cs408.netNetwork', 'cs408.netNetwork', 'cs408.netNetwork', 'cs408.netNetwork', 'cs408.netNetwork', 'cs408.netNetwork', 'cs408.netNetwork']
      return {
        learn: CN_LEARN_EXTRA.map((title, i) => {
          const node = pack?.chapters.find(n => n.chapter === chKeys[i] && n.kind === 'learn')
          return { title, ...(node ? { chapterId: chKeys[i], chapterTitle: cleanPrefix(node.title), kind: 'learn' as const } : {}) }
        }),
        practice: plainTopics([
          '奈奎斯特与香农信道极限速率计算', 'CRC 循环冗余码生成多项式计算', 'GBN 与 SR 滑动窗口序号计算',
          'CSMA/CD 最小帧长与争用期计算', '子网划分与 VLSM 变长子网掩码大题', 'CIDR 路由聚合与最长前缀匹配大题',
          'IP 数据报首部字段与分片偏移计算', 'ARP/RIP/OSPF 路由表更新过程分析', 'TCP 三次握手与四次挥手序号确认号',
          'TCP 滑动窗口与发送窗口推进计算', 'TCP 拥塞控制（慢开始/拥塞避免/快恢复）曲线大题', 'HTTP/DNS 网络综合拓扑大题',
        ]),
        review: plainTopics(['计网各层协议与端口号速记表', 'CIDR 与子网划分计算错题重做', 'TCP 拥塞窗口曲线错题重做', '计网真题选择题限时混刷', '计网协议栈框架图脱稿画一遍']),
      }
    }
  }

  // ---------- 考研政治 / 数学 / 英语 ----------
  if (/政治/.test(s)) {
    return {
      learn: detailTopicsWithTag(KY_POL_LEARN, 'learn'),
      practice: detailTopicsWithTag(KY_POL_PRACTICE, 'practice'),
      review: plainTopics([
        '马原哲学原理框架默写（唯物论/辩证法/认识论/唯物史观）', '毛中特“帽子题”对应表背诵',
        '史纲时间轴与会议文献对照复习', '思修法律易混概念速记', '政治错题本二刷与多选题陷阱复盘',
        '时政年度热点最后冲刺背诵',
      ]),
    }
  }
  if (isMath && targetType !== '专升本') {
    const learn = filterMathByCategory(KY_MATH_LEARN, s, extrasMathCategory).map(item => ({
      ...item, chapterTitle: moduleTagOf(item.title) || undefined, kind: 'learn' as const,
    }))
    const practice = filterMathByCategory(KY_MATH_PRACTICE, s, extrasMathCategory).map(item => ({
      ...item, chapterTitle: '题型训练', kind: 'practice' as const,
    }))
    return {
      learn,
      practice,
      review: plainTopics(['历年真题分章节错题回炉', '高数与线代核心公式定理默写', '计算准确率专项训练（积分/极限）', '真题高频易错题型重做', '整套真题限时模拟与失分分析']),
    }
  }
  if (isEng) {
    return {
      learn: detailTopicsWithTag(KY_ENG_LEARN, 'learn'),
      practice: detailTopicsWithTag(KY_ENG_PRACTICE, 'practice'),
      review: plainTopics(['高频核心词与同义替换复盘', '历年真题阅读错题二刷', '长难句拆分速度专项训练', '大小作文个性化模板默写', '近三年真题全真模拟精析']),
    }
  }

  // ---------- 法考 ----------
  if (targetType === '法考') {
    const subjKey = rule.id
    if (subjKey === 'minfa') {
      return {
        learn: MINFA_DETAIL.map((title, i) => ({
          title, chapterId: ['fk.minfa.zongze', 'fk.minfa.zongze', 'fk.minfa.zongze', 'fk.minfa.zongze', 'fk.minfa.zongze', 'fk.minfa.zongze', 'fk.minfa.zongze', 'fk.minfa.zongze', 'fk.minfa.wuquan', 'fk.minfa.wuquan', 'fk.minfa.wuquan', 'fk.minfa.wuquan', 'fk.minfa.hetong', 'fk.minfa.hetong', 'fk.minfa.hetong', 'fk.minfa.hetong', 'fk.minfa.qinquan', 'fk.minfa.hunyin'][i],
          chapterTitle: '民法', kind: 'learn',
        })),
        practice: plainTopics(['民事法律行为效力案例分析题', '担保物权顺位与抵押质押综合题', '合同解除、违约责任与违约金酌减真题', '债权代位权与撤销权诉讼案例', '表见代理与无权处分合同效力辨析', '侵权责任归责原则与共同侵权真题', '请求权基础思维小案例限时写', '民法总则与物权编错题二刷', '合同编典型合同真题精练', '民法主观大案例综合限时写']),
        review: plainTopics(['民法担保与合同高频考点速记', '民法易混请求权基础对比表', '民法历年错题重做', '民法真题套卷限时精练', '民法核心法条序号索引复习']),
      }
    }
    if (subjKey === 'xingfa') {
      return {
        learn: XINGFA_DETAIL.map((title, i) => ({
          title, chapterId: i < 12 ? 'fk.xingfa.zongze' : 'fk.xingfa.fenze', chapterTitle: '刑法', kind: 'learn',
        })),
        practice: plainTopics(['犯罪主观罪过与因果关系案例分析', '正当防卫与犯罪未遂中止区分题', '共同犯罪实行过限与身份共犯案例', '罪数形态（想象竞合与牵连犯）辨析', '财产犯罪五罪名（抢/盗/诈/占/敲）区分案例', '人身犯罪与绑架、非法拘禁结合题', '自首立功坦白与累犯量刑情节案例', '刑法主观观点展示题限时写作', '刑法分则重点罪名法条检索练习']),
        review: plainTopics(['刑法总则构成要件体系图默写', '相似财产罪名区分口诀速记', '刑法错题本二刷', '刑法历年主观真题观点复盘', '刑法分则高频罪名要件回顾']),
      }
    }
    if (subjKey === 'xingsu') {
      return { learn: plainTopics(XINGSU_DETAIL), practice: plainTopics(['刑诉管辖与回避综合真题', '辩护与法律援助真题精练', '非法证据排除规则案例分析', '强制措施期限与程序错题对比', '审查起诉与不起诉真题专练', '二审上诉不加刑与再审启动案例', '刑诉法条定位与主观案例限时写']), review: plainTopics(['刑诉期限数字表格速记', '三大诉讼法易混对比回顾', '刑诉错题重做与模拟卷限时']) }
    }
    if (subjKey === 'minssu') {
      return { learn: plainTopics(MINSU_DETAIL), practice: plainTopics(['民诉地域与专属管辖案例判断', '共同诉讼人与第三人撤销之诉辨析', '证明责任分配真题专项', '一审与二审裁判方式对比真题', '再审事由与执行异议之诉案例', '民诉主观法条定位与案例训练']), review: plainTopics(['民诉程序流程图默画', '民诉数字期限速记', '民诉真题错题回炉', '民诉模拟卷限时训练']) }
    }
    if (subjKey === 'xingzheng') {
      return { learn: plainTopics(XINGZHENG_DETAIL), practice: plainTopics(['许可处罚强制设定权限对比真题', '行政处罚听证与执行程序案例', '行政复议与行政诉讼衔接管辖题', '行政诉讼被告确认与第三人资格案例', '行政诉讼证据与判决类型真题', '国家赔偿范围与赔偿义务机关计算', '行政法主观法条定位限时训练']), review: plainTopics(['行政法三张对比表背诵', '行政诉讼法条索引速查', '行政法真题错题二刷', '行政法主观真题限时写']) }
    }
    if (subjKey === 'shangfa') {
      return { learn: plainTopics(SHANGFA_DETAIL), practice: plainTopics(['股东出资加速到期与抽逃出资案例', '股权转让与股东优先购买权真题', '法人人格否认与股东代表诉讼案例', '破产债权清偿顺序与抵销权真题', '票据无因性与抗辩切断案例', '经济法与知识产权真题刷练', '商法主观综合案例（民商融合）限时写']), review: plainTopics(['公司法数字比例与期限速记', '商经知小法高频考点背诵', '商法错题回炉与真题限时']) }
    }
    if (subjKey === 'lilun') {
      return { learn: plainTopics(LILUN_DETAIL), practice: plainTopics(['法律规则逻辑结构与原则适用题', '法律解释方法与法的渊源真题', '宪法修改程序与宪法监督真题', '全国人大与常委会职权区分题', '公民基本权利与限制真题', '理论法真题套卷限时训练', '法治思想主观题提纲与成文训练']), review: plainTopics(['宪法数字口诀与朝代制度速记', '法理学核心概念辨析回顾', '法治思想核心段落默写', '理论法错题最后一遍过筛']) }
    }
    if (subjKey === 'sanguo') {
      return { learn: plainTopics(SANGUO_DETAIL), practice: plainTopics(['海洋法与外交领事豁免真题', '反致与公共秩序保留真题', '涉外合同侵权婚姻家庭法律适用题', '国际商事仲裁协议与裁决执行题', '贸易术语 FOB/CIF 风险转移真题', 'CISG 公约适用范围与根本违约案例', '三国法真题限时刷练']), review: plainTopics(['国私法律适用规则口诀默写', '国经术语与贸易规则速记表', '三国法真题错题回顾']) }
    }
  }

  // ---------- 考公 ----------
  if (targetType === '考公') {
    if (rule.id === 'xingce') {
      // 若用户只选了总「行测」，按性价比顺序（资料→判断→言语→数量→常识）推进课程表
      return {
        learn: [...plainTopics(ZILIAO_TOPICS.slice(0, 5)), ...plainTopics(PANDUAN_TOPICS.slice(0, 5)), ...plainTopics(YANYU_TOPICS.slice(0, 4)), ...plainTopics(SHULIANG_TOPICS.slice(0, 3)), ...plainTopics(['常识判断：宪法与民法核心考点'])],
        practice: [...plainTopics(PANDUAN_TOPICS.slice(7)), ...plainTopics(ZILIAO_TOPICS.slice(6)), ...plainTopics(YANYU_TOPICS.slice(6)), ...plainTopics(SHULIANG_TOPICS.slice(4, 8)), ...plainTopics(['行测五大模块混合限时组练'])],
        review: plainTopics(['行测真题套卷限时模拟（行测总卷）', '资料分析与判断推理错题重做', '言语与数量高频错题回炉', '公式卡与常识速记卡复盘']),
      }
    }
    if (rule.id === 'ziliao') return { learn: plainTopics(ZILIAO_TOPICS), practice: plainTopics(['增长率与增长量比大小限时练', '比重变化判断与计算秒杀练', '平均数与倍数综合资料限时2篇', '资料分析综合分析题选项取舍策略', '资料分析4篇整套限时模拟']), review: plainTopics(['资料分析公式卡默写', '资料分析审题陷阱错题重做', '资料分析4篇限时保温']) }
    if (rule.id === 'panduan') return { learn: plainTopics(PANDUAN_TOPICS), practice: plainTopics(['图形推理30题限时与特征图复盘', '翻译推理与真假推理综合限时', '加强削弱论证模型20题精练', '定义判断与类比推理保分练习', '判断推理40题整模块限时模拟']), review: plainTopics(['图推规律体系图默写', '论证模型选项陷阱错题重做', '判断推理真题限时保温']) }
    if (rule.id === 'yanyu') return { learn: plainTopics(YANYU_TOPICS), practice: plainTopics(['中心理解题20题限时精练', '逻辑填空成语辨析20题', '语句排序与语句表达15题', '细节理解题陷阱识别限时练', '言语理解40题整模块限时模拟']), review: plainTopics(['高频易混成语速记', '言语错题文段结构回读', '言语真题模块限时保温']) }
    if (rule.id === 'shuliang') return { learn: plainTopics(SHULIANG_TOPICS), practice: plainTopics(['工程与行程问题限时10题', '利润与浓度问题限时10题', '排列组合与概率限时10题', '容斥与几何问题限时10题', '真题数量简单题限时挑练']), review: plainTopics(['数量核心公式卡片默写', '数量错题重做与挑题感培养']) }
    if (rule.id === 'changshi') return { learn: plainTopics(['宪法：国家机构职权与公民基本权利', '民法：民事行为能力、物权与合同常识', '刑法与行政法常识高频考点', '马克思主义哲学原理与唯物辩证法', '宏观经济：货币财政政策与经济学名词', '中国古代史朝代更替与重大事件', '中国近代史重要会议与时间节点', '文学常识：先秦至唐宋名家名篇', '科技常识：物理化学生活现象原理', '科技常识：生物地理与航天成就', '地理国情：行政区划、地形与气候', '时政热点：近一年重要会议与科技成就']), practice: plainTopics(['法律常识20题限时自测', '政治经济常识20题限时自测', '历史人文常识20题限时自测', '科技地理常识20题限时自测']), review: plainTopics(['常识高频错题速记卡翻阅', '近半年时政要点冲刺背诵']) }
    if (rule.id === 'shenlun') {
      return {
        learn: detailTopicsWithTag(SHENLUN_DETAIL_LIST, 'learn'),
        practice: detailTopicsWithTag([
          '归纳概括真题精练：概括基层治理问题（200字限时20分钟）',
          '归纳概括真题精练：概括优化营商环境举措（250字）',
          '综合分析真题精练：词句理解“有形的空间与无形的理念”',
          '综合分析真题精练：观点评价型题目（对“城市留人”的看法）',
          '提出对策真题精练：针对农村快递最后一公里提对策',
          '提出对策真题精练：青少年心理健康问题对策撰写',
          '公文写作实战：撰写一份社区阅读活动倡议书（400字）',
          '公文写作实战：撰写调研座谈会讲话稿提纲与正文（500字）',
          '公文写作实战：撰写工作情况汇报/简报（450字）',
          '公文写作实战：撰写经验交流发言稿（500字）',
          '大作文审题立意训练：5 道真题题干只写立意与 3 个分论点',
          '大作文开头与结尾专项打磨：同一主题写两种风格开头',
          '大作文完整成文训练（一）：科技与产业创新主题（1000字）',
          '大作文完整成文训练（二）：基层治理与民生主题（1000字）',
          '大作文完整成文训练（三）：文化传承与乡村振兴主题（1000字）',
          '申论套卷限时模拟（国考/联考真题一套，按考试时间掐表）',
        ], 'practice'),
        review: plainTopics(['申论真题小题限时作答与批改', '申论大作文立意提纲与限时成文', '申论规范词与公文格式速记', '申论历年真题套卷模拟', '优秀范文结构拆解与仿写']),
      }
    }
  }

  // ---------- 专升本 ----------
  if (targetType === '专升本') {
    if (isMath) {
      return {
        learn: fromPackNodes('专升本', '高等数学', () => true, 'learn', true),
        practice: fromPackNodes('专升本', '高等数学', () => true, 'practice', true),
        review: plainTopics(['高数基本公式默写与错题回炉', '高数真题基础与中档计算限时练', '高数历年真题套卷模拟']),
      }
    }
    if (isEng) {
      return {
        learn: plainTopics(['核心词汇与固定搭配记忆', '英语时态语态系统梳理', '非谓语动词（不定式/动名词/分词）', '定语从句与关系词辨析', '名词性从句与状语从句', '虚拟语气与倒装强调句', '阅读理解：细节题定位技巧', '阅读理解：主旨与推断题技巧', '完形填空固定搭配与语境', '汉译英常用句型与词序', '写作模板：议论文三段式结构', '写作模板：书信通知格式与句式']),
        practice: plainTopics(['语法单选限时30题与错题分析', '阅读理解限时2篇精读复盘', '完形填空限时2篇精练', '汉译英句子专项训练10句', '英语作文独立成文练习1篇', '专升本英语真题题型组合练']),
        review: plainTopics(['高频词汇与短语滚动复习', '英语语法错题本回炉', '英语作文模板限时默写', '英语真题套卷限时模拟']),
      }
    }
    // 计算机 / 语文 / 政治 / 专业课
    if (/计算机/.test(s)) {
      return {
        learn: plainTopics(['计算机发展与信息编码（二进制/十六进制转换）', '计算机系统组成：硬件五大部件', 'CPU、存储器与输入输出设备指标', '操作系统功能与Windows文件管理', 'Windows控制面板与系统设置', 'Word文字处理：样式/段落/页面排版', 'Word进阶：表格/图片/邮件合并与目录', 'Excel基础：公式、相对绝对引用', 'Excel函数：SUM/AVERAGE/IF/VLOOKUP与统计', 'Excel图表与数据排序筛选分类汇总', 'PowerPoint演示文稿制作与放映设置', '计算机网络基础：拓扑、协议与IP地址', '互联网应用：浏览器/邮件/网络安全常识', '算法与程序设计基础：流程图与进制逻辑']),
        practice: plainTopics(['二进制十进制十六进制转换限时练', '计算机硬件与软件选择题刷练', 'Windows文件操作快捷键上机实操', 'Word排版综合操作上机实操', 'Excel公式与函数上机实操与纠错', 'Excel图表与数据管理综合操作', 'PPT幻灯片母版与动画操作上机', '网络IP地址与子网基础题练习', '计算机选择填空限时模拟卷']),
        review: plainTopics(['计算机基础易混数字考点速记', 'Office操作步骤与快捷键默写', '计算机真题错题重做与限时模拟']),
      }
    }
    const pack = subjectPackFor(targetType, s)
    if (pack) {
      const learn = fromPackNodes(targetType, s, () => true, 'learn', true)
      const practice = fromPackNodes(targetType, s, () => true, 'practice', true)
      if (learn.length) {
        return {
          learn,
          practice: practice.length ? practice : learn.map(item => ({ title: `${item.title} 章节题库练习` })),
          review: plainTopics([`${s}核心知识点背诵默写`, `${s}历年真题限时模拟与订正`, `${s}错题本最后一轮复盘`]),
        }
      }
    }
  }

  // ---------- 专业课（考研）与通用兜底 ----------
  if (style.id === 'kaoyan-standard' || style.id === 'kaoyan-408') {
    return {
      learn: XUEKE_PROFESSIONAL.map((title, i) => ({ title: `${i < 9 ? title : title}（${s}）`.slice(0, 26) })),
      practice: plainTopics([
        `${s}章节习题精练与错题标记`, `${s}核心公式/定理应用计算`, `${s}经典大题限时动笔训练`,
        `${s}重难点概念对比与框架默写`, `${s}历年真题分题型精做`, `${s}真题高频简答/论述语料整理`,
        `${s}跨章节综合题训练`, `${s}薄弱章节专题回炉`, `${s}真题套卷限时模拟`,
      ]),
      review: plainTopics([`${s}核心笔记与公式手册回看`, `${s}错题本重点题目重做`, `${s}历年真题高频错题复盘`, `${s}全真模拟与答题规范训练`]),
    }
  }

  return {
    learn: plainTopics([
      '核心概念与基础定义精读', '基础知识框架与章节逻辑梳理', '考纲模块一重点精学', '考纲模块二重点精学',
      '考纲模块三重点精学', '考纲模块四重点精学', '典型例题精讲与独立重做', '基础公式与原理推导记忆',
      '高频考点初步归纳', '跨章节综合知识串联',
    ]),
    practice: plainTopics([
      '分题型专项练习与方法归纳', '重点模块限时刷题训练', '错题归因与同类题变式练习',
      '真题分章节精练与命题规律总结', '综合应用题限时突破', '易混知识点对比默写',
      '套卷限时模拟与用时统计', '薄弱章节二轮回炉刷题',
    ]),
    review: plainTopics([
      '核心考点清单逐项自测', '错题本重点题最后一轮重做', '历年真题全真模拟与复盘', '核心公式与要点速记默写',
    ]),
  }
}
