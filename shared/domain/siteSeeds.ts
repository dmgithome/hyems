// --------------------------------------------
// 现场运维初始数据（S6）：检查项依据 HW-BD-01～05、HW-BD-08 记录表与 HW-TZ-01“设备检查项”；
// 计划规则依据 HW-MNT-01 / HW-TZ-04 年度计划；分级依据 HW-INC-01 §6；验收测试依据 HW-IMP-01 §8；考核依据 HW-BD-11。
// 首次启动写入，之后在设置中维护；均为示例，可增删改。
// --------------------------------------------
import type { CheckKind, DeviceCategory, ExamItem, AcceptanceTest } from './siteOps';

export interface CheckItemSeed {
  group: string;
  name: string;
  basis: string;
  is_key?: boolean;
  code?: string;
  result_type?: 'OK_NG' | 'NUMBER' | 'TEXT';
  unit?: string;
  range_min?: number;
  range_max?: number;
}

export const CHECK_ITEM_SEEDS: Partial<Record<CheckKind, Partial<Record<DeviceCategory, CheckItemSeed[]>>>> = {
  "MONTHLY": {
    "GZ": [
      {
        "group": "使用环境",
        "name": "设备周边无积水、热源和堆物，离墙及散热空间充足",
        "basis": "HW-BD-01"
      },
      {
        "group": "使用环境",
        "name": "电源线、插头、插座完好无发热，未私接插线板",
        "basis": "HW-BD-01",
        "is_key": true
      },
      {
        "group": "柜体结构",
        "name": "柜体无倾斜变形，脚轮锁止有效",
        "basis": "HW-BD-01"
      },
      {
        "group": "柜体结构",
        "name": "柜门、玻璃、门封、把手完好，开关顺滑",
        "basis": "HW-BD-01"
      },
      {
        "group": "柜体结构",
        "name": "设备编号、位置标识及操作卡（HW-KP-01）在位且为现行版本",
        "basis": "HW-BD-01",
        "code": "OP_CARD"
      },
      {
        "group": "系统网络",
        "name": "终端开机、显示和触摸响应正常",
        "basis": "HW-BD-01"
      },
      {
        "group": "系统网络",
        "name": "系统时间准确（误差≤1分钟），设备在线",
        "basis": "HW-BD-01"
      },
      {
        "group": "系统网络",
        "name": "账号密码及已启用的人脸/NFC/指静脉/指纹登录可用",
        "basis": "HW-BD-01"
      },
      {
        "group": "系统网络",
        "name": "柜组主柜、副柜均在线（单柜填\"不适用\"）",
        "basis": "HW-BD-01"
      },
      {
        "group": "系统网络",
        "name": "本月申领记录结果均为\"成功\"",
        "basis": "HW-BD-01"
      },
      {
        "group": "系统网络",
        "name": "\"异常记录查询\"无未处理异常",
        "basis": "HW-BD-01"
      },
      {
        "group": "门锁识别",
        "name": "开门正常，关门后可靠锁闭",
        "basis": "HW-BD-01",
        "is_key": true
      },
      {
        "group": "门锁识别",
        "name": "关门后自动盘点启动并完成，取用归还列表与实物一致",
        "basis": "HW-BD-01"
      },
      {
        "group": "门锁识别",
        "name": "扫码枪识别正常（扫码配置或一码多件适用）",
        "basis": "HW-BD-01"
      },
      {
        "group": "门锁识别",
        "name": "日常语音提示、状态异常播报正常",
        "basis": "HW-BD-01"
      },
      {
        "group": "预警记录",
        "name": "库存预警、效期预警已处理或有跟踪",
        "basis": "HW-BD-01"
      },
      {
        "group": "预警记录",
        "name": "越权取用、取用未归还预警已处理或有跟踪",
        "basis": "HW-BD-01"
      },
      {
        "group": "预警记录",
        "name": "本月已完成整库盘点，盘点异常处理记录完整",
        "basis": "HW-BD-01"
      },
      {
        "group": "预警记录",
        "name": "温湿度记录连续、预警已处置（配置温湿度时适用）",
        "basis": "HW-BD-01"
      }
    ],
    "GW": [
      {
        "group": "环境结构",
        "name": "屋内通道畅通，无积水、热源和杂物堆放",
        "basis": "HW-BD-02"
      },
      {
        "group": "环境结构",
        "name": "货架、层板、货位标签完好，无倾斜松动",
        "basis": "HW-BD-02"
      },
      {
        "group": "环境结构",
        "name": "电源、网络设备及线缆完好，未私接电源",
        "basis": "HW-BD-02"
      },
      {
        "group": "环境结构",
        "name": "门禁入口及领还台操作卡（HW-KP-02）在位且为现行版本",
        "basis": "HW-BD-02",
        "code": "OP_CARD"
      },
      {
        "group": "门禁系统",
        "name": "门禁屏显示正常，与主系统显示\"已连接\"",
        "basis": "HW-BD-02",
        "is_key": true
      },
      {
        "group": "门禁系统",
        "name": "门禁登录方式（人脸/NFC/指纹/指静脉/密码）可用",
        "basis": "HW-BD-02"
      },
      {
        "group": "门禁系统",
        "name": "通道门开启、关闭和锁闭正常",
        "basis": "HW-BD-02"
      },
      {
        "group": "门禁系统",
        "name": "电子围栏报警正常（查看近期报警记录或经许可测试）",
        "basis": "HW-BD-02"
      },
      {
        "group": "领还台货架",
        "name": "领还台终端开机正常，系统时间准确，设备在线",
        "basis": "HW-BD-02"
      },
      {
        "group": "领还台货架",
        "name": "领还台读码区盘点（领还台盘点/开始盘点）读取完整",
        "basis": "HW-BD-02"
      },
      {
        "group": "领还台货架",
        "name": "货架终端及扫码枪识别正常",
        "basis": "HW-BD-02"
      },
      {
        "group": "PDA",
        "name": "PDA 电量、充电座正常",
        "basis": "HW-BD-02"
      },
      {
        "group": "PDA",
        "name": "PDA 登录及连接配置正常，可执行耗材盘点和补盘",
        "basis": "HW-BD-02"
      },
      {
        "group": "预警记录",
        "name": "本月申领记录结果均为\"成功\"，\"异常记录查询\"无未处理异常",
        "basis": "HW-BD-02"
      },
      {
        "group": "预警记录",
        "name": "库存、效期、越权取用、取用未归还预警已处理或有跟踪",
        "basis": "HW-BD-02"
      },
      {
        "group": "预警记录",
        "name": "本月已完成智能屋+手术间盘点，差异已处理",
        "basis": "HW-BD-02"
      }
    ],
    "DW": [
      {
        "group": "环境结构",
        "name": "屋内通道畅通，无积水、热源和杂物堆放",
        "basis": "HW-BD-02"
      },
      {
        "group": "环境结构",
        "name": "货架、层板、货位标签完好，无倾斜松动",
        "basis": "HW-BD-02"
      },
      {
        "group": "环境结构",
        "name": "电源、网络设备及线缆完好，未私接电源",
        "basis": "HW-BD-02"
      },
      {
        "group": "环境结构",
        "name": "门禁入口及领还台操作卡（HW-KP-02）在位且为现行版本",
        "basis": "HW-BD-02",
        "code": "OP_CARD"
      },
      {
        "group": "门禁系统",
        "name": "门禁屏显示正常，与主系统显示\"已连接\"",
        "basis": "HW-BD-02",
        "is_key": true
      },
      {
        "group": "门禁系统",
        "name": "门禁登录方式（人脸/NFC/指纹/指静脉/密码）可用",
        "basis": "HW-BD-02"
      },
      {
        "group": "门禁系统",
        "name": "通道门开启、关闭和锁闭正常",
        "basis": "HW-BD-02"
      },
      {
        "group": "门禁系统",
        "name": "电子围栏报警正常（查看近期报警记录或经许可测试）",
        "basis": "HW-BD-02"
      },
      {
        "group": "领还台货架",
        "name": "领还台终端开机正常，系统时间准确，设备在线",
        "basis": "HW-BD-02"
      },
      {
        "group": "领还台货架",
        "name": "领还台读码区盘点（领还台盘点/开始盘点）读取完整",
        "basis": "HW-BD-02"
      },
      {
        "group": "领还台货架",
        "name": "货架终端及扫码枪识别正常",
        "basis": "HW-BD-02"
      },
      {
        "group": "PDA",
        "name": "PDA 电量、充电座正常",
        "basis": "HW-BD-02"
      },
      {
        "group": "PDA",
        "name": "PDA 登录及连接配置正常，可执行耗材盘点和补盘",
        "basis": "HW-BD-02"
      },
      {
        "group": "预警记录",
        "name": "本月申领记录结果均为\"成功\"，\"异常记录查询\"无未处理异常",
        "basis": "HW-BD-02"
      },
      {
        "group": "预警记录",
        "name": "库存、效期、越权取用、取用未归还预警已处理或有跟踪",
        "basis": "HW-BD-02"
      },
      {
        "group": "预警记录",
        "name": "本月已完成智能屋+手术间盘点，差异已处理",
        "basis": "HW-BD-02"
      }
    ],
    "HJ": [
      {
        "group": "联机状态",
        "name": "货架主机在线，后台可通过院内网地址访问",
        "basis": "HW-BD-03"
      },
      {
        "group": "联机状态",
        "name": "货架、货位连接正常，货位列表状态均为\"正常\"",
        "basis": "HW-BD-03"
      },
      {
        "group": "联机状态",
        "name": "货位智慧屏显示正常",
        "basis": "HW-BD-03"
      },
      {
        "group": "联机状态",
        "name": "主机时间准确（误差≤1分钟）",
        "basis": "HW-BD-03"
      },
      {
        "group": "申领状态",
        "name": "自动申领按设定申领日提交，无申领失败",
        "basis": "HW-BD-03"
      },
      {
        "group": "申领状态",
        "name": "缺货货位已申领，无漏申领导致临床缺货",
        "basis": "HW-BD-03"
      },
      {
        "group": "申领状态",
        "name": "申领失败或同步异常已记录并反馈",
        "basis": "HW-BD-03"
      },
      {
        "group": "货品摆放",
        "name": "一个货位只放一种耗材（经配置的固定套装除外）",
        "basis": "HW-BD-03"
      },
      {
        "group": "货品摆放",
        "name": "单货位摆放不超过 20 kg，无超重变形",
        "basis": "HW-BD-03"
      },
      {
        "group": "货品摆放",
        "name": "货位无压靠、异物和临时堆放",
        "basis": "HW-BD-03"
      },
      {
        "group": "货品摆放",
        "name": "抽检 2 个货位取放计数正确（货位号：________）",
        "basis": "HW-BD-03"
      },
      {
        "group": "设备状态",
        "name": "货架、货位无倾斜、变形、松动",
        "basis": "HW-BD-03"
      },
      {
        "group": "设备状态",
        "name": "电源与线缆完好",
        "basis": "HW-BD-03"
      },
      {
        "group": "设备状态",
        "name": "操作卡（HW-KP-03）在位且为现行版本",
        "basis": "HW-BD-03",
        "code": "OP_CARD"
      },
      {
        "group": "参数数据",
        "name": "预警值、申领值与近期用量匹配（需调整的已记录）",
        "basis": "HW-BD-03"
      },
      {
        "group": "参数数据",
        "name": "耗材停用、新增或调整已在货位配置中更新",
        "basis": "HW-BD-03"
      },
      {
        "group": "参数数据",
        "name": "商品库、仓库与 SPD 同步正常",
        "basis": "HW-BD-03"
      }
    ],
    "SJ": [
      {
        "group": "环境电源",
        "name": "使用独立插座供电，电源线、插头完好无发热",
        "basis": "HW-BD-04",
        "is_key": true
      },
      {
        "group": "环境电源",
        "name": "周边无热源、阳光直射和遮挡，散热空间充足",
        "basis": "HW-BD-04"
      },
      {
        "group": "制冷柜体",
        "name": "压缩机/风机运行无异常噪音和振动",
        "basis": "HW-BD-04",
        "is_key": true
      },
      {
        "group": "制冷柜体",
        "name": "门封严密，柜内无结霜、凝露、积水",
        "basis": "HW-BD-04"
      },
      {
        "group": "制冷柜体",
        "name": "柜门关闭后可靠锁闭",
        "basis": "HW-BD-04",
        "is_key": true
      },
      {
        "group": "制冷柜体",
        "name": "冷凝器、散热网无明显积尘",
        "basis": "HW-BD-04"
      },
      {
        "group": "温湿度",
        "name": "柜内温湿度在设定范围内（温度____℃，湿度____%RH）",
        "basis": "HW-BD-04",
        "is_key": true
      },
      {
        "group": "温湿度",
        "name": "参考温湿度计读数____℃，与系统显示偏差在允许范围内",
        "basis": "HW-BD-04"
      },
      {
        "group": "温湿度",
        "name": "温湿度记录连续无断档，超限及趋势预警均已启用",
        "basis": "HW-BD-04"
      },
      {
        "group": "温湿度",
        "name": "本月温湿度预警均已处置并记入 HW-BD-08",
        "basis": "HW-BD-04"
      },
      {
        "group": "系统识别",
        "name": "终端显示正常，系统时间准确，设备在线",
        "basis": "HW-BD-04"
      },
      {
        "group": "系统识别",
        "name": "取用快速盘点、归还整库盘点功能正常",
        "basis": "HW-BD-04"
      },
      {
        "group": "系统识别",
        "name": "扫码枪（一码多试剂）识别正常",
        "basis": "HW-BD-04"
      },
      {
        "group": "系统识别",
        "name": "试剂开盒取用功能正常，开盒效期预警设置有效",
        "basis": "HW-BD-04"
      },
      {
        "group": "预警记录",
        "name": "试剂效期、效期、库存预警已处理或有跟踪",
        "basis": "HW-BD-04"
      },
      {
        "group": "预警记录",
        "name": "本月申领记录均为\"成功\"，\"异常记录查询\"无未处理异常",
        "basis": "HW-BD-04"
      },
      {
        "group": "预警记录",
        "name": "操作卡（HW-KP-04）在位且为现行版本",
        "basis": "HW-BD-04",
        "code": "OP_CARD"
      }
    ],
    "JQ": [
      {
        "group": "通用",
        "name": "设备完好：结构、外观、电源线缆完好",
        "basis": "HW-TZ-01"
      },
      {
        "group": "通用",
        "name": "网络连通，设备在线",
        "basis": "HW-TZ-01"
      },
      {
        "group": "通用",
        "name": "标识完整（含设备编号、位置标识、操作卡）",
        "basis": "HW-TZ-01",
        "code": "OP_CARD"
      },
      {
        "group": "通用",
        "name": "核心功能正常",
        "basis": "HW-TZ-01"
      }
    ],
    "OTHER": [
      {
        "group": "通用",
        "name": "设备完好：结构、外观、电源线缆完好",
        "basis": "HW-TZ-01"
      },
      {
        "group": "通用",
        "name": "网络连通，设备在线",
        "basis": "HW-TZ-01"
      },
      {
        "group": "通用",
        "name": "标识完整（含设备编号、位置标识、操作卡）",
        "basis": "HW-TZ-01",
        "code": "OP_CARD"
      },
      {
        "group": "通用",
        "name": "核心功能正常",
        "basis": "HW-TZ-01"
      }
    ]
  },
  "QUARTERLY": {
    "GZ": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "读写器/天线连接",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "整库盘点 2 次一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "门锁门磁",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "人脸/NFC/指纹/指静脉识别",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "主副柜通信",
        "basis": "HW-BD-05"
      }
    ],
    "GW": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "通道门及报警",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "电子围栏灵敏度",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "领还台读码区读取",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "货架扫码枪",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "PDA 电池与盘点上传",
        "basis": "HW-BD-05"
      }
    ],
    "DW": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "通道门及报警",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "电子围栏灵敏度",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "领还台读码区读取",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "货架扫码枪",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "PDA 电池与盘点上传",
        "basis": "HW-BD-05"
      }
    ],
    "HJ": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "≥3 个货位计数校验（必要时去皮）",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "货位固件版本",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "主机校时",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "后台访问及 SPD 连通",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "仓库/商品同步",
        "basis": "HW-BD-05"
      }
    ],
    "SJ": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "冷凝器/散热网清洁",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "排水与除霜",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "开门后温度恢复",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "传感器比对（HW-BD-08）",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "温湿度及开盒预警设置",
        "basis": "HW-BD-05"
      },
      {
        "group": "设备专项",
        "name": "快速/整库盘点",
        "basis": "HW-BD-05"
      }
    ],
    "JQ": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      }
    ],
    "OTHER": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      }
    ]
  },
  "ANNUAL": {
    "GZ": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "年度综合",
        "name": "年度复核：版本",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：关键配置",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：故障趋势",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：部件与备件风险",
        "basis": "HW-TZ-01"
      }
    ],
    "GW": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "年度综合",
        "name": "年度复核：系统版本",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：设备清单",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：数据记录",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：故障趋势",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：关键部件",
        "basis": "HW-TZ-01"
      }
    ],
    "DW": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "年度综合",
        "name": "年度复核：设备清单",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：版本",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：库存记录",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：故障趋势",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：关键部件",
        "basis": "HW-TZ-01"
      }
    ],
    "HJ": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "年度综合",
        "name": "年度复核：主机时间",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：固件",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：关键参数",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：货位映射",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：故障趋势",
        "basis": "HW-TZ-01"
      }
    ],
    "SJ": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "年度综合",
        "name": "年度复核：温控趋势",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：版本",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：关键配置",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：制冷",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：传感器风险",
        "basis": "HW-TZ-01"
      }
    ],
    "JQ": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "年度综合",
        "name": "年度复核：版本",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：关键配置",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：故障趋势",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：部件与备件风险",
        "basis": "HW-TZ-01"
      }
    ],
    "OTHER": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "年度综合",
        "name": "年度复核：版本",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：关键配置",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：故障趋势",
        "basis": "HW-TZ-01"
      },
      {
        "group": "年度综合",
        "name": "年度复核：部件与备件风险",
        "basis": "HW-TZ-01"
      }
    ]
  },
  "SENSOR": {
    "SJ": [
      {
        "group": "比对准备",
        "name": "参考温湿度计证书在有效期内，探头放置位置已记录",
        "basis": "HW-BD-08"
      },
      {
        "group": "比对准备",
        "name": "探头静置 ≥ 30 分钟后读数",
        "basis": "HW-BD-08"
      },
      {
        "group": "比对结果",
        "name": "温度平均偏差（三组读数）",
        "basis": "HW-BD-08",
        "result_type": "NUMBER",
        "unit": "℃",
        "range_min": -0.5,
        "range_max": 0.5,
        "is_key": true
      },
      {
        "group": "比对结果",
        "name": "湿度平均偏差（三组读数）",
        "basis": "HW-BD-08",
        "result_type": "NUMBER",
        "unit": "%RH",
        "range_min": -5,
        "range_max": 5,
        "is_key": true
      },
      {
        "group": "设置状态",
        "name": "每个货柜均已设置温湿度监测",
        "basis": "HW-BD-08"
      },
      {
        "group": "设置状态",
        "name": "超限预警已启用",
        "basis": "HW-BD-08",
        "is_key": true
      },
      {
        "group": "设置状态",
        "name": "趋势预警已启用",
        "basis": "HW-BD-08"
      },
      {
        "group": "设置状态",
        "name": "保存间隔正常",
        "basis": "HW-BD-08"
      },
      {
        "group": "设置状态",
        "name": "参数与医院确认的范围一致",
        "basis": "HW-BD-08"
      }
    ]
  },
  "SPECIAL": {
    "GZ": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      }
    ],
    "GW": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      }
    ],
    "DW": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      }
    ],
    "HJ": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      }
    ],
    "SJ": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      }
    ],
    "JQ": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      }
    ],
    "OTHER": [
      {
        "group": "清洁",
        "name": "外部清洁：柜体、门体、显示屏、读码区、扫码窗口",
        "basis": "HW-BD-05"
      },
      {
        "group": "清洁",
        "name": "散热清洁：散热口、风扇口无积尘",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "结构紧固：门铰链、把手、门锁、层板、货位、脚轮",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "门封与门体：门封贴合有弹性，开关门顺滑",
        "basis": "HW-BD-05"
      },
      {
        "group": "紧固检查",
        "name": "电源与线缆：电源线、插头、插座、接地及可见线缆完好",
        "basis": "HW-BD-05",
        "is_key": true
      },
      {
        "group": "系统",
        "name": "系统时间准确，软件版本与台账一致",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "异常记录、操作日志（视频日志）检查无未处理异常",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "用户与权限复核：离岗人员账号及生物特征信息已停用/删除",
        "basis": "HW-BD-05"
      },
      {
        "group": "系统",
        "name": "关键参数与配置基线一致（预警、消耗、申领、盘点、功能启用）",
        "basis": "HW-BD-05"
      },
      {
        "group": "盘点",
        "name": "整库盘点或货位数量核对结果与实物一致",
        "basis": "HW-BD-05"
      }
    ]
  }
};

/** 默认计划规则（需求 6.2） */
export const PLAN_RULE_SEEDS: Array<{ device_category: string; kind: CheckKind; frequency: 'MONTHLY' | 'QUARTERLY' | 'YEARLY'; generate_rule: string; due_rule: string }> = [
  { device_category: 'ALL', kind: 'MONTHLY', frequency: 'MONTHLY', generate_rule: 'M1', due_rule: 'M25' },
  { device_category: 'ALL', kind: 'QUARTERLY', frequency: 'QUARTERLY', generate_rule: 'QEND_M1', due_rule: 'QEND_LAST_WORKDAY' },
  { device_category: 'SJ', kind: 'SENSOR', frequency: 'QUARTERLY', generate_rule: 'QEND_M1', due_rule: 'QEND_LAST_WORKDAY' },
  { device_category: 'ALL', kind: 'ANNUAL', frequency: 'YEARLY', generate_rule: '10-01', due_rule: '12-15' },
];

/** 默认分级规则（HW-INC-01 §6）；未命中为二级，冒烟、异味、进水恒为一级 */
export const LEVEL_RULE_SEEDS: Array<{ device_category: string; symptom: string; level: 1 | 2 | 3 }> = [
  { device_category: 'SJ', symptom: '温度报警', level: 1 },
  { device_category: 'SJ', symptom: '无法开机', level: 1 },
  { device_category: 'ALL', symptom: '温度报警', level: 2 },
  { device_category: 'ALL', symptom: '无法开机', level: 2 },
  { device_category: 'ALL', symptom: '柜门打不开', level: 2 },
  { device_category: 'ALL', symptom: '无法识别 / 扫码失败', level: 2 },
  { device_category: 'ALL', symptom: '网络断开', level: 2 },
  { device_category: 'ALL', symptom: '屏幕无显示', level: 3 },
  { device_category: 'ALL', symptom: '其他', level: 3 },
];

/** 安装验收默认测试项（HW-IMP-01 §8） */
export const ACCEPTANCE_TEST_SEEDS: AcceptanceTest[] = [
  { code: 'BASIC', name: '基础状态', content: '启动、供电、网络、时间、显示、门锁 / 门禁、日志和设备在线；连续运行稳定，无未解释报警' },
  { code: 'CORE', name: '核心业务', content: '登录、入库 / 上架、取用、归还、盘点、申领、查询及异常提示；流程完整，记录与实际一致' },
  { code: 'IDENTIFY', name: '识别 / 计数', content: '射频、扫码、称重或其他识别方式的正常、边界和异常场景；满足项目验收标准，差异可复核' },
  { code: 'ALERT', name: '预警与温控', content: '库存、效期、离线、门开、温湿度等预警已启用；阈值正确，触发、恢复和记录正常' },
  { code: 'INTERFACE', name: '接口与数据', content: '主数据、库存、业务记录、计费 / 申领、错误重试和重复防护；方向、字段、数量和状态核对一致' },
  { code: 'RECOVERY', name: '应急恢复', content: '断电、断网、设备停用、人工替代、恢复后数据和库存核对；方案可执行，责任人与记录方式明确' },
];

/** 操作考核默认评分项（HW-BD-11） */
export const EXAM_ITEM_SEEDS: ExamItem[] = [
  { code: 'THEORY', name: '理论知识', full_score: 30, is_key: false },
  { code: 'LOGIN', name: '登录与安全', full_score: 10, is_key: true },
  { code: 'TAKE_RETURN', name: '取用与归还', full_score: 30, is_key: true },
  { code: 'STOCK_QUERY', name: '库存查询与盘点', full_score: 10, is_key: false },
  { code: 'EXCEPTION', name: '异常处置', full_score: 20, is_key: true },
];
