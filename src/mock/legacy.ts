/**
 * 历史（旧 store 口径）订单样本，用于演示 R-01 的 express → deliver 迁移。
 * 字段名与旧 src/types 对齐，不参与新数据层直接渲染。
 */
import type { LegacyOrderShape } from '../services/migration'

export const legacyOrderFixtures = (now: number): LegacyOrderShape[] => [
  {
    id: 'lg_express_1',
    no: 'CE2612178101',
    type: 'express',
    title: '南门驿站取一个中号纸箱',
    desc: '取件码 8-2-1043，纸箱有点重（约 4kg），介意勿接。',
    fromWhere: '菜鸟驿站（南门）',
    address: '竹园 3 号楼 · 楼下交接点',
    senderName: '林同学',
    posterId: 'p1',
    bounty: 6,
    createdAt: now - 9 * 60000,
    deadlineAt: now + 36 * 60000,
    status: 'PENDING'
  },
  {
    id: 'lg_print_1',
    no: 'CE2612178102',
    type: 'print',
    title: '图书馆打印 3 页 A4 双面',
    desc: '文件已发到打印店邮箱，黑白即可。',
    fromWhere: '图书馆 1F 自助打印机',
    address: '图书馆南门',
    senderName: '林同学',
    posterId: 'p1',
    bounty: 5,
    createdAt: now - 26 * 3600000,
    deadlineAt: now - 25 * 3600000,
    acceptedAt: now - 25.5 * 3600000,
    pickedAt: now - 25.2 * 3600000,
    deliveredAt: now - 25 * 3600000,
    completedAt: now - 24.8 * 3600000,
    status: 'COMPLETED',
    runnerId: 'r1',
    runnerName: '许一鸣',
    evidence: [{ label: '取件照片', note: '打印件页数齐全', at: now - 25.2 * 3600000 }],
    rating: { stars: 5, tags: ['准时'], comment: '很快。', at: now - 24.5 * 3600000 }
  },
  {
    id: 'lg_medicine_1',
    no: 'CE2612178103',
    type: 'medicine',
    title: '校医院药房代取感冒药',
    desc: '处方已开好，报手机号尾号 4021。',
    fromWhere: '校医院药房',
    address: '竹园 3 号楼 · 楼下交接点',
    senderName: '林同学',
    posterId: 'p1',
    bounty: 12,
    createdAt: now - 5 * 3600000,
    deadlineAt: now - 4 * 3600000,
    status: 'PENDING'
  },
  {
    id: 'lg_queue_1',
    no: 'CE2612178104',
    type: 'queue',
    title: '第一食堂代排队打两份饭',
    desc: '二楼 6 号窗口，帮排 15 分钟。',
    fromWhere: '第一食堂二层 6 号窗口',
    address: '第一食堂二层',
    senderName: '高同学',
    posterId: 'p2',
    bounty: 8,
    createdAt: now - 40 * 60000,
    deadlineAt: now + 20 * 60000,
    status: 'PENDING'
  },
  {
    id: 'lg_express_abnormal',
    no: 'CE2612178105',
    type: 'express',
    title: '杏园自提点取两件小包裹',
    desc: '两个小件，放到 6 号楼楼下快递架即可。',
    fromWhere: '杏园自提点',
    address: '杏园 6 号楼 · 楼下交接点',
    senderName: '高同学',
    posterId: 'p2',
    bounty: 8,
    createdAt: now - 6 * 3600000,
    deadlineAt: now - 5 * 3600000,
    status: 'ABNORMAL',
    abnormalKind: 'damaged',
    runnerId: 'r1',
    runnerName: '许一鸣',
    evidence: [{ label: '送达照片', note: '包裹外箱破损', at: now - 5.2 * 3600000 }]
  }
]
