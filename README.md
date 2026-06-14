# 🎰 Lottery Engine - 营销抽奖活动引擎后端

> 一套支撑 **大转盘 / 九宫格 / 砸金蛋 / 刮刮卡** 多玩法的企业级营销抽奖活动引擎。

---

## ✨ 功能总览

| 模块 | 功能点 |
|---|---|
| **活动配置** | 活动周期（起止时间）、4 种玩法、多渠道投放、6 种灰度发布模式、暂停/上下线开关 |
| **奖池概率** | 3 种库存扣减模式（总量/时段/奖项等级）、多奖项权重概率、N 次必中保底、动态概率（连不中/累计次数/时间段） |
| **资格账户** | 4 种抽奖次数来源（每日免费/任务/消费/积分兑换）、标签+等级+地域三维资格（AND/OR 匹配）、日限/总限 |
| **抽奖内核** | 10 步原子化事务流水线、SAGA 回滚、双锁（库存锁+账户锁）、库存与次数并发扣减绝不超发、幂等去重 |
| **奖品发放** | 可插拔发放器插件体系、3 种奖品类型（优惠券/积分/实物）+ 安慰奖、失败补偿（指数退避重试 + 降级） |
| **风控系统** | 设备指纹/IP/用户三维频控、黑名单、异常中奖检测（胜率/连中/高价值）、人工审核钩子 |
| **数据播报** | 中奖记录、用户维度/活动维度查询、实时滚动播报队列、活动数据看板、审核管理 |

---

## 🏗️ 架构设计

### 模块划分

```
src/
├── config/              # 基础配置（全局配置/日志/Redis连接池）
├── common/              # 通用工具
│   ├── RedisKey.ts      # 所有 Redis Key 的统一命名空间
│   ├── utils.ts         # ID生成、时间工具、概率算法、哈希
│   └── lock.ts          # 分布式锁（SET NX PX + Lua 原子解锁 + 指数退避重试）
├── types/               # 类型系统（枚举/接口/统一错误码）
│
├── modules/             # 核心业务模块（按领域拆分，互不直接依赖Service层）
│   ├── activity/        # ①活动配置模块 - ActivityService
│   ├── prizePool/       # ②奖池概率模块 - PrizePoolService
│   ├── account/         # ③资格账户模块 - DrawAccountService
│   ├── risk/            # ④风控模块 - RiskControlService
│   ├── delivery/        # ⑤奖品发放模块 - PrizeDeliveryService + PluginRegistry
│   ├── broadcast/       # ⑥数据播报模块 - DataBroadcastService
│   └── lottery/         # ⑦抽奖内核模块 - LotteryCoreService (编排以上所有)
│
├── bootstrap/           # 启动引导
│   └── SampleDataInitializer.ts  # 演示数据（4种玩法活动+6档奖池+风控规则）
│
└── api/                 # HTTP 接口层
    ├── middleware.ts    # TraceID / Mock鉴权 / 请求日志 / 全局错误处理
    ├── controllers/     # 按领域拆分的控制器
    ├── routes.ts        # 路由注册
    └── ...
└── app.ts               # Express 应用启动入口
```

### 内核编排：SAGA 事务流水线

`LotteryCoreService.draw()` 内部是一个 10 步流水线，每一步如果产生了副作用，都会将**逆向操作**推入 `rollbackSteps` 栈（LIFO 逆序执行）。

```
  ┌───────────────────────────────────────────────────────────────┐
  │  分布式全局锁：SET lotto:lock:draw:{idempotentKey} NX PX 10s  │
  └────────────────────────────┬──────────────────────────────────┘
                               │
  ┌────────────────────────────▼──────────────────────────────────┐
  │ STEP 0 幂等检查：是否已处理过该 idempotentKey？                │
  │         └─ 命中则直接返回原结果，保证重试安全                   │
  └────────────────────────────┬──────────────────────────────────┘
                               │
  ┌────────────────────────────▼──────────────────────────────────┐
  │ STEP 1 活动校验：状态 / 时间 / 渠道 / 灰度 / 资格               │
  └────────────────────────────┬──────────────────────────────────┘
                               │
  ┌────────────────────────────▼──────────────────────────────────┐
  │ STEP 2 风控前置：黑名单 / 用户+设备+IP 三维频控                 │
  └────────────────────────────┬──────────────────────────────────┘
                               │
  ┌────────────────────────────▼──────────────────────────────────┐
  │ STEP 3 扣减抽奖次数（账户级分布式锁）                           │
  │         └─ 失败直接抛出，rollback 注册【返还次数】              │
  └────────────────────────────┬──────────────────────────────────┘
                               │
  ┌────────────────────────────▼──────────────────────────────────┐
  │ STEP 4 概率抽奖：动态概率计算 → 保底判定 → 加权随机选择          │
  │         └─ 无库存则最多重试 3 次移除该奖项继续选                │
  └────────────────────────────┬──────────────────────────────────┘
                               │
  ┌────────────────────────────▼──────────────────────────────────┐
  │ STEP 5 风控后置：连中阈值 / 胜率异常 / 高价值奖品 → 审核标记     │
  └────────────────────────────┬──────────────────────────────────┘
                               │
  ┌────────────────────────────▼──────────────────────────────────┐
  │ STEP 6 扣减库存（奖品类分布式锁 + Lua 原子扣减）                │
  │         └─ 扣减失败 → 降级为【未中奖】，rollback 注册【返还库存】│
  └────────────────────────────┬──────────────────────────────────┘
                               │
  ┌────────────────────────────▼──────────────────────────────────┐
  │ STEP 7 落库抽奖记录（Redis）                                    │
  └────────────────────────────┬──────────────────────────────────┘
                               │
  ┌────────────────────────────▼──────────────────────────────────┐
  │ STEP 8 更新账户统计：连中/连不中计数、累计次数                   │
  └────────────────────────────┬──────────────────────────────────┘
                               │
  ┌────────────────────────────▼──────────────────────────────────┐
  │ STEP 9 写入幂等标记（30天过期）                                 │
  └────────────────────────────┬──────────────────────────────────┘
                               │
  ┌────────────────────────────▼──────────────────────────────────┐
  │ STEP 10 发放派发 + 实时播报 + 看板统计                          │
  │         └─ 发放失败 → 触发安慰奖补偿                            │
  └────────────────────────────┬──────────────────────────────────┘
                               │
  ┌────────────────────────────▼──────────────────────────────────┐
  │  释放分布式全局锁 / 返回抽奖结果                                 │
  └───────────────────────────────────────────────────────────────┘
```

异常发生在任何一步 → **SAGA 逆序执行 rollbackSteps**（先返还库存、再返还次数），保证状态最终一致。

---

## 🔐 关键方案设计详解

### 1. 库存并发扣减：绝不超发的三重保证

**问题**：在高并发下，两个请求可能都读到 stock=1，然后都扣减成功，导致 stock=-1（超发）。

**三重防线方案**：

| 层级 | 机制 | 说明 |
|---|---|---|
| **第一层：分布式互斥锁** | `DistributedLock` + 单奖品粒度 | `SET lotto:stock:lock:{poolId}:{prizeId}` NX PX 5000ms，保证同一时刻只有一个请求在操作该奖品库存 |
| **第二层：Lua 原子 CHECK-AND-SET** | `PrizePoolService.deductStock()` 中的脚本 | 读取 → 判断 → 扣减 三步在 Redis 单线程内完成，杜绝 TOCTOU 竞态 |
| **第三层：业务兜底** | 扣减失败则降级为「未中奖」 | 极端情况下（Lua脚本也失败），不抛出异常而是改为 not_won，绝不让用户看到错误 |

> **取舍说明**：为什么不用 `DECR` + 判断返回值？因为我们还要支持 **TIME_SLOT 双维度扣减**（扣时段库存 + 扣总库存，任一个失败都要回滚）。Lua 脚本比多次网络往返更可靠。
>
> 为什么不用数据库乐观锁？抽奖场景 QPS 高、延迟敏感，Redis 单线程 + Lua 是性能最优解。

**Lua 扣减脚本**（位于 [PrizePoolService.deductStock](src/modules/prizePool/PrizePoolService.ts#L179-L208)）：

```lua
local stock_key = KEYS[1]
local quantity = tonumber(ARGV[1])
local current = tonumber(redis.call("get", stock_key) or "0")
if current >= quantity then
    local new_val = current - quantity
    redis.call("set", stock_key, new_val)
    return {1, new_val}  -- 成功, 剩余库存
else
    return {0, current}  -- 失败, 当前库存
end
```

### 2. 抽奖事务幂等：三种手段结合

| 手段 | 位置 | 作用范围 |
|---|---|---|
| **IdempotentKey** | 客户端传入 + `lotto:idem:{key}` 存储 30 天 | 业务层：同一请求（如用户点击多次）只处理一次 |
| **全局分布式锁** | `lotto:lock:draw:{idempotentKey}` | 并发层：同一 idemKey 的并行请求串行化 |
| **DrawRecord 快照** | 幂等命中时从 drawId 反查完整记录 | 数据层：保证返回结果与首次完全一致 |

**客户端最佳实践**：
- `idempotentKey` = `{userId}:{activityId}:{客户端生成的UUID}`
- 点击「抽奖」时生成并存入 UI 状态，直到请求成功/明确失败前复用同一个 key
- 网络超时重试也复用同一个 key → 不会多扣次数、不会重复中奖

### 3. 可插拔扩展机制

#### 3.1 新增一种发放类型（如 Q币、话费）

只需实现 `DeliveryPlugin` 接口 + 注册到 `DeliveryPluginRegistry`：

```typescript
// 1. 新建文件 src/modules/delivery/plugins/QBCoinPlugin.ts
class QBCoinPlugin implements DeliveryPlugin {
  readonly type = PrizeType.QB_COIN as any;  // 扩展枚举
  readonly name = 'QBCoinDelivery';

  async deliver(userId, prizeId, payload): Promise<DeliveryResult> {
    // 调用 Q币 开放平台 API
    return { success: true, externalId: `QB_${txnId}` };
  }
}

// 2. 在 DeliveryPluginRegistry 构造函数中注册
this.register(new QBCoinPlugin());
```

#### 3.2 新增一种玩法（如「盲盒」）

1. 在 `PlayType` 枚举加 `MYSTERY_BOX = 'mystery_box'`
2. 活动配置模板 `templateConfig` 中定义盲盒专属参数
3. 前端按 `playType` 渲染不同交互，后端抽奖逻辑**完全复用**
   —— **内核不关心玩法**，玩法只是展示层概念

#### 3.3 新增一种资格规则（如「新用户专享」）

`QualificationRule.extraConditions` 留了扩展字段，配合自定义 checker 注入即可。

---

## 📊 概率算法

### 加权随机算法（`probabilityBasedPick`）

```
奖项A: 概率5   |----|
奖项B: 概率20  |-------------------|
奖项C: 概率30  |------------------------------|
未中奖: 概率45 |---------------------------------------------|
                       ↑ random(0~100)=32 → 命中奖项C
```

- 概率值**不需要**归一化到 100，内部自动求和
- 库存为 0 的奖项直接从候选列表剔除（避免选中后才发现没库存）

### 动态概率触发

| 规则类型 | 触发条件 | 示例效果 |
|---|---|---|
| `consecutive_not_won` | 连续未中 N 次 | 连不中5次后，积分奖概率 ×2，券概率 ×1.5 |
| `total_draws` | 累计抽奖 N 次 | 老客回馈，奖品总权重提升 |
| `time_range` | 指定时间段 | 晚8-10点「黄金场」大奖概率翻倍 |

### N次保底

```
用户连不中计数 >= guaranteeCount
    → 仅从 guaranteePrizeIds 里按权重重归一化后抽取
    → 若保底奖池也没库存 → 回退普通抽奖 → 仍未中则下次继续触发
```

---

## 🛡️ 风控策略

### 频控维度（滑动窗口）

```
用户维度：  每分≤30次 / 每时≤300次 / 每日≤1000次  ┐
设备维度：  每分≤60次（同设备多账号识别）         ├→ 任一触发硬拦截
IP维度：    每分≤300次（同IP羊毛党识别）         ┘
```

### 异常中奖检测

- **连中 ≥ 3 次** → 标记人工审核
- **近 20 次抽奖胜率 ≥ 40%** → 标记人工审核
- **奖品等级 ≤ 2**（头等/二等奖等高价值）→ 标记人工审核

### 人工审核钩子

审核通过 → 发放奖品；审核拒绝 → 自动返还库存

```
WON_PENDING_REVIEW  →  管理员 approve  →  WON_APPROVED  →  触发发放
                                     ↘  reject  →  WON_REJECTED  →  返还库存
```

---

## 🚀 快速开始

### 环境依赖
- Node.js ≥ 18
- Redis ≥ 6.0（用于库存、分布式锁、幂等、频控、看板）

### 安装 & 运行

```bash
# 1. 安装依赖
npm install

# 2. 启动本地 Redis（6379 默认端口，无密码）
#    Windows:  redis-server.exe
#    Mac/Linux: redis-server

# 3. 开发模式运行（自动初始化4套演示活动）
npm run dev

# 4. 生产构建
npm run build && npm start
```

### 快速测试

```bash
# 健康检查
curl http://localhost:3000/api/health

# 抽奖（大转盘演示活动，每日免费次数）
curl -X POST http://localhost:3000/api/draw \
  -H "Content-Type: application/json" \
  -H "x-user-id: test_user_001" \
  -H "x-user-level: 5" \
  -H "x-channel: app" \
  -d '{
    "activityId": "act_wheel_demo",
    "drawSource": "daily_free",
    "idempotentKey": "test001"
  }'

# 查看数据看板
curl http://localhost:3000/api/admin/activities/act_wheel_demo/dashboard

# 查看实时滚动播报
curl http://localhost:3000/api/activities/act_wheel_demo/broadcast
```

### 主要 API 列表

| Method | Path | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查 |
| GET | `/api/activities` | 活动列表 |
| GET | `/api/activities/:id` | 活动详情+奖池+库存 |
| GET | `/api/activities/:id/eligibility` | 资格校验（灰度+标签+等级+地域） |
| POST | `/api/activities` | 创建活动 |
| GET | `/api/activities/:id/account` | 用户抽奖账户（剩余次数/统计） |
| POST | `/api/activities/:id/grant-count` | 补发抽奖次数（任务/消费触发） |
| GET | `/api/activities/:id/history` | 用户中奖记录 |
| GET | `/api/activities/:id/broadcast` | 实时滚动播报列表 |
| POST | `/api/draw` | **执行抽奖**（核心接口） |
| GET | `/api/admin/activities/:id/dashboard` | 活动数据看板 |
| GET | `/api/admin/activities/:id/pending-reviews` | 待审核中奖列表 |
| POST | `/api/admin/draws/:drawId/review` | 人工审核通过/拒绝 |
| POST | `/api/admin/blacklist` | 加入黑名单 |

---

## 📝 生产部署建议

1. **Redis 升级为集群或哨兵**：避免单点故障
2. **数据持久化**：当前全量 Redis，生产应加 MySQL 层：
   - 抽奖记录异步写 MySQL（canal 或 binlog 同步）
   - 看板数据 T+1 离线聚合
3. **发放插件生产化**：
   - 接入真实优惠券中心（RPC / HTTP）
   - 接入积分账户系统
   - 实物奖品对接订单/物流系统
4. **审核流程接入 OA**：`manualReviewHook.webhookUrl` 填企业内部审批流
5. **发放补偿任务**：用定时任务每 1 分钟调 `/api/admin/delivery/process`
6. **安全加固**：
   - `authMockMiddleware` 替换为真实 JWT / Session 鉴权
   - 增加签名校验防接口刷
   - 风控规则按业务调整阈值

---

## 📁 文件索引（点击跳转）

| 模块 | 核心文件 |
|---|---|
| 配置 | [config/index.ts](src/config/index.ts) \| [config/redis.ts](src/config/redis.ts) \| [config/logger.ts](src/config/logger.ts) |
| 通用 | [common/lock.ts](src/common/lock.ts) \| [common/utils.ts](src/common/utils.ts) \| [common/RedisKey.ts](src/common/RedisKey.ts) |
| 类型 | [types/enums.ts](src/types/enums.ts) \| [types/index.ts](src/types/index.ts) \| [types/errors.ts](src/types/errors.ts) |
| 活动 | [ActivityService.ts](src/modules/activity/ActivityService.ts) |
| 奖池 | [PrizePoolService.ts](src/modules/prizePool/PrizePoolService.ts) |
| 账户 | [DrawAccountService.ts](src/modules/account/DrawAccountService.ts) |
| 风控 | [RiskControlService.ts](src/modules/risk/RiskControlService.ts) |
| 发放 | [PrizeDeliveryService.ts](src/modules/delivery/PrizeDeliveryService.ts) |
| 播报 | [DataBroadcastService.ts](src/modules/broadcast/DataBroadcastService.ts) |
| **内核** | **[LotteryCoreService.ts](src/modules/lottery/LotteryCoreService.ts)** ⭐ |
| API | [api/routes.ts](src/api/routes.ts) \| [api/middleware.ts](src/api/middleware.ts) |
| 入口 | [app.ts](src/app.ts) \| [SampleDataInitializer.ts](src/bootstrap/SampleDataInitializer.ts) |

---

*© 2025 Lottery Engine - Designed for high-concurrency marketing campaigns*
