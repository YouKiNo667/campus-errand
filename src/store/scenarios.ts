import type { AppState, Order, ScenarioDef, ScenarioStep } from '../types'
import { makeEvidence, makeOrder, makeProblem, makeTimeline, pushTimeline } from './factory'
import { uid } from '../utils/format'
import { clamp } from '../utils/rules'

const now = () => Date.now()

const ensureOrder = (d: AppState, order: Order) => {
  d.orders = [order, ...d.orders.filter((o) => o.no !== order.no)]
}

const byNo = (d: AppState, no: string) => d.orders.find((o) => o.no === no)

const runnerOf = (d: AppState, id: string) => d.runners.find((r) => r.id === id)!

const note = (
  d: AppState,
  scene: string,
  severity: 'blocker' | 'major' | 'minor' | 'info',
  text: string,
  role: string,
  orderNo?: string
) => {
  d.problems = [makeProblem(scene, severity, text, role, now(), orderNo), ...d.problems]
}

const openDispute = (
  d: AppState,
  order: Order,
  kind: Order['abnormalKind'],
  claim: string,
  claimedBy: 'sender' | 'runner'
) => {
  const dispute = {
    id: uid('dp'),
    orderId: order.id,
    orderNo: order.no,
    kind: kind || 'disputed',
    claim,
    claimedBy,
    status: 'open' as const,
    creditDelta: 0,
    compensation: 0,
    createdAt: now()
  }
  d.disputes = [dispute, ...d.disputes]
  order.disputeId = dispute.id
  return dispute
}

const step = (label: string, expect: string): ScenarioStep => ({ label, expect })

export const SCENARIOS: ScenarioDef[] = [
  {
    key: 'no-taker',
    title: '无人接单',
    tag: '运力',
    desc: '3 元悬赏 + 模糊地址，20 分钟内没有任何跑腿员接单。',
    finding: '超时无人接单时没有自动退款 / 改派，发单方只能自己盯着。',
    steps: [
      step('发布一条 3 元悬赏、20 分钟时限的代取订单', '接单大厅出现该单，但悬赏过低，无人接单'),
      step('时间推进到截止后 6 分钟，仍无人接单', '订单显示「已超时」，状态却仍是待接单'),
      step('平台人工将该单标记为超时异常', '订单进入异常超时，但没有任何退款或改派动作')
    ],
    apply: (d, i) => {
      const no = 'CE2612178201'
      if (i === 0) {
        ensureOrder(
          d,
          makeOrder({
            now: now(),
            no,
            type: 'express',
            title: '西区取一件快递',
            desc: '小件，不着急。',
            fromWhere: '菜鸟驿站（南门）',
            address: '西区 3 栋',
            senderName: d.senderName,
            bounty: 3,
            minutes: 20,
            source: 'scenario',
            redlineFlags: ['地址较模糊，仅写「西区 3 栋」，无单元与电话']
          })
        )
        note(
          d,
          '无人接单',
          'minor',
          '悬赏 3 元低于常用区间（6—15 元），且地址缺少单元号，跑腿员看不到明确交接点。',
          '平台',
          no
        )
        return
      }
      const order = byNo(d, no)
      if (!order) return
      if (i === 1) {
        order.deadlineAt = now() - 6 * 60000
        pushTimeline(order, '已超过约定时限', '系统', now(), {
          detail: '仍在等待接单，未触发任何兜底',
          tone: 'danger'
        })
        note(
          d,
          '无人接单',
          'major',
          '超时 6 分钟仍是「待接单」，没有自动退款、改派或提醒机制，发单方只能反复刷新。',
          '发单方',
          no
        )
        return
      }
      if (i === 2) {
        order.status = 'ABNORMAL'
        order.abnormalKind = 'timeout'
        pushTimeline(order, '平台标记为超时异常', '平台仲裁', now(), {
          detail: '人工介入，但退款需线下沟通',
          tone: 'warn'
        })
        note(
          d,
          '无人接单',
          'major',
          '超时无人接单只能人工标记，缺少自动退款与「重新发单」一键入口。',
          '平台',
          no
        )
      }
    }
  },
  {
    key: 'runner-late',
    title: '跑腿员超时',
    tag: '时效',
    desc: '已接单、已取件，配送环节超出约定时限 12 分钟才送达。',
    finding: '超时只在订单详情里显示，发单方没有任何实时提醒与补偿。',
    steps: [
      step('创建一条已接单的代买药订单（陈可接单）', '我的任务 / 订单总览出现已接单'),
      step('跑腿员取件并上传取件照片', '状态变为已取件，证据区出现照片'),
      step('跑腿员开始配送', '状态变为配送中，倒计时开始走'),
      step('时间推进到时限之后（超时 12 分钟）', '订单出现「已超时」标记，但没有任何推送'),
      step('跑腿员迟到 12 分钟送达', '平台扣 8 分，发单方却拿不到任何补偿')
    ],
    apply: (d, i) => {
      const no = 'CE2612178202'
      const nowTs = now()
      if (i === 0) {
        ensureOrder(
          d,
          makeOrder({
            now: nowTs,
            no,
            type: 'medicine',
            title: '校医院代取退烧药',
            desc: '处方已开，报手机尾号 4021。',
            fromWhere: '校医院药房',
            address: '竹园 3 号楼 · 楼下交接点',
            senderName: d.senderName,
            bounty: 10,
            minutes: 25,
            status: 'ACCEPTED',
            runner: runnerOf(d, 'r2'),
            acceptedAgo: 1,
            source: 'scenario'
          })
        )
        return
      }
      const order = byNo(d, no)
      if (!order) return
      if (i === 1) {
        order.status = 'PICKED'
        order.pickedAt = nowTs
        order.evidence = [makeEvidence('取件照片', '药房窗口取药后拍摄，药盒清晰', 1, nowTs)]
        pushTimeline(order, '已取件并留证', order.runnerName || '跑腿员', nowTs, { tone: 'success' })
        return
      }
      if (i === 2) {
        order.status = 'DELIVERING'
        pushTimeline(order, '开始配送', order.runnerName || '跑腿员', nowTs, {
          detail: '预计 8 分钟送达'
        })
        return
      }
      if (i === 3) {
        order.deadlineAt = nowTs - 12 * 60000
        note(
          d,
          '跑腿员超时',
          'major',
          '配送中超时 12 分钟，发单方端没有任何提醒，只能自己看倒计时；跑腿员端也没有超时预警。',
          '发单方',
          no
        )
        return
      }
      if (i === 4) {
        order.status = 'CONFIRMING'
        order.deliveredAt = nowTs
        order.lateMinutes = 12
        order.evidence = [...order.evidence, makeEvidence('送达照片', '药袋挂在门把手，超时 12 分钟', 2, nowTs)]
        const r = runnerOf(d, 'r2')
        r.credit = clamp(r.credit - 8, 0, 100)
        pushTimeline(order, '超时送达', order.runnerName || '跑腿员', nowTs, {
          detail: '平台扣 8 分，发单方无补偿',
          tone: 'danger'
        })
        note(
          d,
          '跑腿员超时',
          'major',
          '超时只扣跑腿员 8 分，没有对发单方的赔付规则，也没有「超时自动改派」。',
          '平台',
          no
        )
      }
    }
  },
  {
    key: 'damage-claim',
    title: '物品损坏索赔',
    tag: '纠纷',
    desc: '代取的玻璃水杯送达后碎裂，发单方发起损坏索赔。',
    finding: '损坏没有定损标准，赔付金额完全靠人工拍。',
    steps: [
      step('创建一条已送达待确认的代取订单（含取件 / 送达照片）', '订单处于待确认，证据齐全'),
      step('发单方发起「物品损坏」争议，索赔 45 元', '订单转异常·争议中，进入仲裁队列'),
      step('平台判定跑腿员全责：扣 12 分、赔付 45 元', '信用分从 92 掉到 80，刚好掉出「优秀」'),
      step('记录赔付结果并归档', '订单仍停在异常，没有「已赔付」终态')
    ],
    apply: (d, i) => {
      const no = 'CE2612178203'
      const nowTs = now()
      if (i === 0) {
        ensureOrder(
          d,
          makeOrder({
            now: nowTs,
            no,
            type: 'express',
            title: '南门驿站取玻璃水杯',
            desc: '易碎品，纸箱里是保温杯，麻烦轻拿。',
            fromWhere: '菜鸟驿站（南门）',
            address: '竹园 3 号楼 · 楼下交接点',
            senderName: d.senderName,
            bounty: 12,
            minutes: 40,
            status: 'CONFIRMING',
            runner: runnerOf(d, 'r1'),
            acceptedAgo: 26,
            pickedAgo: 18,
            deliveredAgo: 4,
            source: 'scenario',
            evidence: [
              makeEvidence('取件照片', '驿站取件，外箱完好', 0, nowTs - 18 * 60000),
              makeEvidence('送达照片', '袋子放在楼下交接点，看不清内部', 3, nowTs - 4 * 60000)
            ]
          })
        )
        return
      }
      const order = byNo(d, no)
      if (!order) return
      if (i === 1) {
        order.status = 'ABNORMAL'
        order.abnormalKind = 'damaged'
        const dispute = openDispute(d, order, 'damaged', '杯身碎裂，内胆凹陷，要求赔付 45 元', 'sender')
        order.disputeId = dispute.id
        pushTimeline(order, '发单方发起损坏索赔', order.senderName, nowTs, {
          detail: '索赔 45 元，等待平台判责',
          tone: 'danger'
        })
        note(
          d,
          '物品损坏索赔',
          'blocker',
          '损坏索赔没有定损标准（谁定价、按什么价），只能靠仲裁人工判断；易碎品也没有额外保价选项。',
          '发单方',
          no
        )
        return
      }
      if (i === 2) {
        const r = runnerOf(d, 'r1')
        r.credit = clamp(r.credit - 12, 0, 100)
        r.complaints += 1
        const dispute = d.disputes.find((x) => x.orderId === order.id)
        if (dispute) {
          dispute.status = 'resolved'
          dispute.fault = 'runner'
          dispute.creditDelta = -12
          dispute.compensation = 45
          dispute.resolution = '取件照片完好、送达照片无法证明交付状态，判跑腿员全责。'
          dispute.resolvedAt = nowTs
        }
        pushTimeline(order, '平台判责：跑腿员全责', '平台仲裁', nowTs, {
          detail: '扣 12 分，赔付 45 元',
          tone: 'danger'
        })
        note(
          d,
          '物品损坏索赔',
          'major',
          '判责后信用分从 92 直接掉到 80，触发「不可接 50 元以上订单」限制，但没有提前告知跑腿员影响。',
          '平台',
          no
        )
        return
      }
      if (i === 3) {
        pushTimeline(order, '赔付已从保证金扣除', '平台仲裁', nowTs, {
          detail: '赔付 45 元，订单归档',
          tone: 'success'
        })
        note(
          d,
          '物品损坏索赔',
          'info',
          '订单在赔付后仍然显示为「异常」，没有「已赔付关闭」终态，发单方容易以为没处理完。',
          '平台',
          no
        )
      }
    }
  },
  {
    key: 'wrong-address',
    title: '地址模糊送错',
    tag: '地址',
    desc: '地址只写「东区 3 栋」，跑腿员放在 A 座，发单方在 B 座。',
    finding: '地址校验只拦空值，不拦模糊地址；送错后判责没有标准。',
    steps: [
      step('创建一条地址只写「东区 3 栋」的订单', '订单本身可发布，地址模糊只作为提示'),
      step('跑腿员按楼栋投放并上传「门口」照片', '订单进入待确认，但证据无法定位具体位置'),
      step('发单方表示没收到，发起争议', '订单转异常·争议中，双方各执一词'),
      step('平台折中判责：双方各担 50%，赔付 10 元', '跑腿员扣 4 分，发单方只拿到一半赔付')
    ],
    apply: (d, i) => {
      const no = 'CE2612178204'
      const nowTs = now()
      if (i === 0) {
        ensureOrder(
          d,
          makeOrder({
            now: nowTs,
            no,
            type: 'express',
            title: '东区取一个文件袋',
            desc: '里面是报名表，尽快。',
            fromWhere: '菜鸟驿站（南门）',
            address: '东区 3 栋',
            senderName: d.senderName,
            bounty: 9,
            minutes: 30,
            status: 'ACCEPTED',
            runner: runnerOf(d, 'r2'),
            acceptedAgo: 6,
            source: 'scenario',
            redlineFlags: ['地址较模糊：缺少单元号 / 楼层 / 联系电话']
          })
        )
        note(
          d,
          '地址模糊',
          'minor',
          '地址「东区 3 栋」缺少单元与电话，发布时只给出提示，没有强制补全。',
          '发单方',
          no
        )
        return
      }
      const order = byNo(d, no)
      if (!order) return
      if (i === 1) {
        order.status = 'CONFIRMING'
        order.pickedAt = nowTs - 12 * 60000
        order.deliveredAt = nowTs
        order.evidence = [
          makeEvidence('取件照片', '驿站取件，文件袋完好', 1, nowTs - 12 * 60000),
          makeEvidence('送达照片', '放在东区 3 栋单元门口，画面只有门禁', 3, nowTs)
        ]
        pushTimeline(order, '按楼栋投放并拍照', order.runnerName || '跑腿员', nowTs, {
          detail: '未联系发单方确认具体单元',
          tone: 'warn'
        })
        note(
          d,
          '地址模糊',
          'major',
          '送达照片只拍到门禁，无法证明是「哪一栋哪一单元」，证据不可定位。',
          '跑腿员',
          no
        )
        return
      }
      if (i === 2) {
        order.status = 'ABNORMAL'
        order.abnormalKind = 'disputed'
        const dispute = openDispute(
          d,
          order,
          'disputed',
          '我住在东区 3 栋 B 座，东西不在，要求全额赔付',
          'sender'
        )
        order.disputeId = dispute.id
        pushTimeline(order, '发单方否认收到，发起争议', order.senderName, nowTs, {
          detail: '订单进入争议中',
          tone: 'danger'
        })
        note(
          d,
          '地址模糊',
          'blocker',
          '争议发生时平台只能看两张照片，没有取件码/定位/电话录音等交叉证据。',
          '平台',
          no
        )
        return
      }
      if (i === 3) {
        const r = runnerOf(d, 'r2')
        r.credit = clamp(r.credit - 4, 0, 100)
        const dispute = d.disputes.find((x) => x.orderId === order.id)
        if (dispute) {
          dispute.status = 'resolved'
          dispute.fault = 'both'
          dispute.creditDelta = -4
          dispute.compensation = 10
          dispute.resolution = '地址信息不足，发单方承担一半责任；跑腿员未电话确认，扣 4 分，赔付 10 元。'
          dispute.resolvedAt = nowTs
        }
        pushTimeline(order, '平台判定双方责任', '平台仲裁', nowTs, {
          detail: '赔付 10 元，跑腿员扣 4 分',
          tone: 'warn'
        })
        note(
          d,
          '地址模糊',
          'info',
          '「双方各担 50%」没有规则依据，同类争议由不同客服判出来的结果可能不一致。',
          '平台',
          no
        )
      }
    }
  },
  {
    key: 'grab-race',
    title: '两人同时抢单',
    tag: '并发',
    desc: '20 元热单，两个跑腿员同时点击接单。',
    finding: '接单没有乐观锁提示，失败方列表还显示可接。',
    steps: [
      step('创建一条 20 元热单', '大厅同时展示给多位跑腿员'),
      step('陈可先点击接单', '订单变为已接单'),
      step('林小满几乎同时点击接单', '失败方只看到一句「手慢了」，没有订单已被谁接走'),
      step('查看林小满的接单大厅', '缓存未刷新，该单仍显示可接，容易重复点击')
    ],
    apply: (d, i) => {
      const no = 'CE2612178205'
      const nowTs = now()
      if (i === 0) {
        ensureOrder(
          d,
          makeOrder({
            now: nowTs,
            no,
            type: 'express',
            title: '加急取两箱矿泉水到实验室',
            desc: '两箱 24 瓶，实验楼 4 层无电梯，悬赏 20 元。',
            fromWhere: '菜鸟驿站（南门）',
            address: '实验楼 A 区 4 层 402',
            senderName: d.senderName,
            bounty: 20,
            minutes: 40,
            source: 'scenario'
          })
        )
        return
      }
      const order = byNo(d, no)
      if (!order) return
      if (i === 1) {
        order.status = 'ACCEPTED'
        order.runnerId = 'r2'
        order.runnerName = '陈可'
        order.acceptedAt = nowTs
        pushTimeline(order, '陈可接单', '陈可', nowTs)
        return
      }
      if (i === 2) {
        note(
          d,
          '两人同时抢单',
          'major',
          '林小满点击接单时订单已被陈可接走，只收到「手慢了」提示，看不到被谁接走、也无法排队候补。',
          '跑腿员',
          no
        )
        return
      }
      note(
        d,
        '两人同时抢单',
        'major',
        '接单大厅缓存 30 秒未刷新，抢单失败后该单仍显示为可接，用户会重复点击并产生二次请求。',
        '跑腿员',
        no
      )
    }
  },
  {
    key: 'weak-evidence',
    title: '送达证据不足',
    tag: '证据',
    desc: '跑腿员没拍照就点送达，补拍的是一张过暗的地面照片。',
    finding: '只校验「有没有照片」，不校验照片是否能作为凭据。',
    steps: [
      step('创建一条已取件的订单（已有取件照片）', '订单可以点「送达」'),
      step('不发照片直接点送达', '被拦截：需要上传送达照片'),
      step('补一张过暗的地面照片并送达', '通过校验，但照片无法证明交接位置'),
      step('发单方确认收货', '订单完成，问题照片留在了证据链里')
    ],
    apply: (d, i) => {
      const no = 'CE2612178206'
      const nowTs = now()
      if (i === 0) {
        ensureOrder(
          d,
          makeOrder({
            now: nowTs,
            no,
            type: 'print',
            title: '打印实验报告 12 页',
            desc: '彩色，装订成册，送到实验楼。',
            fromWhere: '图书馆 1F 自助打印机',
            address: '实验楼 A 区 4 层 402',
            senderName: d.senderName,
            bounty: 11,
            minutes: 45,
            status: 'PICKED',
            runner: runnerOf(d, 'r3'),
            acceptedAgo: 20,
            pickedAgo: 10,
            source: 'scenario',
            evidence: [makeEvidence('取件照片', '打印好的报告，页数齐全', 0, nowTs - 10 * 60000)]
          })
        )
        return
      }
      const order = byNo(d, no)
      if (!order) return
      if (i === 1) {
        note(
          d,
          '送达证据',
          'major',
          '未上传照片点「送达」会被拦截，但提示只有「请上传照片」，没说明需要拍到门牌 / 交接点。',
          '跑腿员',
          no
        )
        return
      }
      if (i === 2) {
        order.status = 'CONFIRMING'
        order.deliveredAt = nowTs
        order.evidence = [...order.evidence, makeEvidence('送达照片', '过暗，只拍到地面，不含门牌', 3, nowTs)]
        pushTimeline(order, '送达（证据质量低）', order.runnerName || '跑腿员', nowTs, {
          detail: '照片过暗，未拍到交接点',
          tone: 'warn'
        })
        note(
          d,
          '送达证据',
          'major',
          '系统只校验是否上传，不校验照片质量：过暗、空白、纯地面照片一样能通过，纠纷时无法作为凭据。',
          '平台',
          no
        )
        return
      }
      if (i === 3) {
        order.status = 'COMPLETED'
        order.completedAt = nowTs
        const r = runnerOf(d, 'r3')
        r.credit = clamp(r.credit + 2, 0, 100)
        pushTimeline(order, '发单方确认收货', order.senderName, nowTs, {
          detail: '悬赏已结算',
          tone: 'success'
        })
        note(
          d,
          '送达证据',
          'info',
          '证据不足的订单仍可正常结案，事后追责时平台拿不出有效凭据。',
          '平台',
          no
        )
      }
    }
  },
  {
    key: 'bad-rating',
    title: '用户恶意差评',
    tag: '信用',
    desc: '准时送达后，发单方给出 1 星、无标签、无说明。',
    finding: '恶意差评只标记不拦截，申诉入口还藏在二级页。',
    steps: [
      step('创建一条已完成订单，并附 1 星无理由差评', '评价区显示 1 星「就是不爽」，评价被标记异常'),
      step('跑腿员发起申诉，平台受理', '订单出现争议记录，等待仲裁'),
      step('平台撤销差评，恢复 3 分信用', '评价被移除，信用分回到 95'),
      step('回看平台数据', '恶意差评的发单方没有任何信用损失')
    ],
    apply: (d, i) => {
      const no = 'CE2612178207'
      const nowTs = now()
      if (i === 0) {
        ensureOrder(
          d,
          makeOrder({
            now: nowTs,
            no,
            type: 'queue',
            title: '第一食堂代排队打两份饭',
            desc: '二楼 6 号窗口，招牌红烧肉，帮排 15 分钟。',
            fromWhere: '第一食堂二层 6 号窗口',
            address: '第一食堂二层',
            senderName: d.senderName,
            bounty: 8,
            minutes: 40,
            status: 'COMPLETED',
            runner: runnerOf(d, 'r1'),
            acceptedAgo: 60,
            pickedAgo: 50,
            deliveredAgo: 40,
            completedAgo: 38,
            source: 'scenario',
            rating: { stars: 1, tags: [], comment: '就是不爽', at: nowTs - 30 * 60000, flagged: true }
          })
        )
        note(
          d,
          '恶意差评',
          'major',
          '1 星、无标签、无描述的评价只被打上「疑似异常」标记，仍直接计入跑腿员信用分。',
          '跑腿员',
          no
        )
        return
      }
      const order = byNo(d, no)
      if (!order) return
      if (i === 1) {
        const dispute = openDispute(d, order, 'disputed', '该单准点送达且拍照留证，1 星无任何说明，申请复核', 'runner')
        order.disputeId = dispute.id
        pushTimeline(order, '跑腿员发起评价申诉', order.runnerName || '跑腿员', nowTs, {
          detail: '等待平台复核',
          tone: 'warn'
        })
        note(
          d,
          '恶意差评',
          'major',
          '申诉入口在订单详情二级页，跑腿员很难发现；申诉期间差评仍在对外展示。',
          '跑腿员',
          no
        )
        return
      }
      if (i === 2) {
        order.rating = undefined
        const r = runnerOf(d, 'r1')
        r.credit = clamp(r.credit + 3, 0, 100)
        const dispute = d.disputes.find((x) => x.orderId === order.id)
        if (dispute) {
          dispute.status = 'resolved'
          dispute.fault = 'none'
          dispute.creditDelta = 0
          dispute.compensation = 0
          dispute.resolution = '复核送达时间与照片，差评缺乏事实依据，予以撤销并恢复 3 分。'
          dispute.resolvedAt = nowTs
        }
        pushTimeline(order, '差评经复核撤销', '平台仲裁', nowTs, {
          detail: '恢复 3 分信用',
          tone: 'success'
        })
        return
      }
      if (i === 3) {
        note(
          d,
          '恶意差评',
          'info',
          '恶意差评撤销后，发单方没有任何信用约束，也没有评价次数限制。',
          '平台',
          no
        )
      }
    }
  },
  {
    key: 'last-minute-cancel',
    title: '临时取消',
    tag: '履约',
    desc: '跑腿员已出发，发单方一键取消。',
    finding: '取消补偿只写在订单里，跑腿员端看不到到账。',
    steps: [
      step('创建一条已接单订单（跑腿员已出发）', '订单进入已接单'),
      step('发单方临时取消', '订单转异常·爽约，扣 3 元补偿'),
      step('查看跑腿员端', '订单直接消失，没有补偿到账明细')
    ],
    apply: (d, i) => {
      const no = 'CE2612178208'
      const nowTs = now()
      if (i === 0) {
        ensureOrder(
          d,
          makeOrder({
            now: nowTs,
            no,
            type: 'medicine',
            title: '代买一盒创可贴和碘伏',
            desc: '药店买最普通的就行，不挑品牌。',
            fromWhere: '校医院药房',
            address: '实验楼 A 区 4 层 402',
            senderName: d.senderName,
            bounty: 9,
            minutes: 35,
            status: 'ACCEPTED',
            runner: runnerOf(d, 'r2'),
            acceptedAgo: 8,
            source: 'scenario'
          })
        )
        return
      }
      const order = byNo(d, no)
      if (!order) return
      if (i === 1) {
        order.status = 'ABNORMAL'
        order.abnormalKind = 'no_show'
        order.cancellation = { by: 'sender', reason: '我突然不需要了', fee: 3 }
        pushTimeline(order, '发单方临时取消', order.senderName, nowTs, {
          detail: '跑腿员已出发，扣 3 元补偿',
          tone: 'danger'
        })
        note(
          d,
          '临时取消',
          'blocker',
          '接单后取消只收 3 元固定补偿，跑腿员已出发的时间成本没有分级标准。',
          '发单方',
          no
        )
        return
      }
      if (i === 2) {
        note(
          d,
          '临时取消',
          'major',
          '跑腿员端「我的任务」里该单直接消失，没有取消提示，也没有补偿到账明细。',
          '跑腿员',
          no
        )
      }
    }
  }
]

export const SCENARIO_MAP: Record<string, ScenarioDef> = SCENARIOS.reduce(
  (acc, s) => ({ ...acc, [s.key]: s }),
  {} as Record<string, ScenarioDef>
)

export const scenarioOrderNo = (key: string) => {
  const found = SCENARIOS.find((s) => s.key === key)
  return found ? found.title : ''
}
