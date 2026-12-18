use axum::{Json, extract::State, http::StatusCode};
use serde::{Deserialize, Serialize};

use super::{ApiError, AppState};

#[derive(Serialize)]
pub(super) struct Notice {
    pub(super) purpose: &'static str,
    pub(super) version: &'static str,
    title: &'static str,
    sections: &'static [Section],
    #[serde(rename = "thirdPartyHost", skip_serializing_if = "Option::is_none")]
    third_party_host: Option<String>,
}

#[derive(Serialize)]
struct Section {
    title: &'static str,
    text: &'static str,
}

pub(super) const EXCEL_EXPORT: Notice = Notice {
    purpose: "excel_export",
    version: "2026-12-02",
    title: "导出 Excel 前请阅读",
    third_party_host: None,
    sections: &[
        Section {
            title: "发送哪些数据",
            text: "小程序会把你本次选中的作息记录发送给本应用的服务器。记录包含标题、类别、起止时间、记录方式、状态及备注等字段。发送前可以返回调整选择。",
        },
        Section {
            title: "数据怎样处理",
            text: "服务器在内存中生成 Excel 并返回文件。这项操作不写入云端数据库，也不向模型服务发送记录。文件可由你在微信中查看或保存。",
        },
        Section {
            title: "你的选择",
            text: "你可同意本次导出，或取消并保留本机记录。确认只适用于这次 Excel 导出。",
        },
    ],
};

pub(super) const ROUTINE_SYNC: Notice = Notice {
    purpose: "routine_sync",
    version: "2026-12-09.2",
    title: "开启云端作息统计前请阅读",
    third_party_host: None,
    sections: &[
        Section {
            title: "发送哪些数据",
            text: "同步时，本应用的服务器会按登录账号接收全部已结束作息记录所涉及的北京时间日期、每日分类时长和记录覆盖分钟，包括今天已经结束的记录。标题、备注和具体起止时刻保存在本机。",
        },
        Section {
            title: "数据怎样处理",
            text: "服务器按账号保存最近一次提交的全历史统计，用于汇总参与用户的日均作息。界面只显示群体统计。同步只传送统计数值，本机记录备份与恢复请使用相应功能。",
        },
        Section {
            title: "你的选择",
            text: "你可以继续使用本机记录，也可以开启云端统计同步。关闭同步会删除你已同步的统计，你的本机记录仍可查看。",
        },
    ],
};

pub(super) const ROUTINE_ANALYSIS: Notice = Notice {
    purpose: "routine_analysis",
    version: "2026-12-18",
    title: "AI 作息分析前请阅读",
    third_party_host: None,
    sections: &[
        Section {
            title: "发送哪些数据",
            text: "小程序会将近七个完整日内的有效天数、分类日均时长和日均覆盖分钟发送到本应用的服务器。还可包含本机算法生成的分类活跃天数、有效片段数、日时长均值及波动、按半小时取整的主要开始时段和离散度。可同时参考你选择的公开调查及去标识的群体汇总，不获取定位。标题、备注和单条记录的具体起止时刻保存在本机。",
        },
        Section {
            title: "数据怎样处理",
            text: "服务端将这些汇总发送给配置的第三方模型服务生成分析。发送内容不含账号标识，本应用服务端不保存分析输入与结果。模型服务按其规则处理请求。",
        },
        Section {
            title: "你的选择",
            text: "确认只适用于本次分析。可以取消，本机作息和统计仍可使用。HTTP 开发版用合成记录联调。",
        },
    ],
};

#[derive(Serialize)]
pub(super) struct Notices {
    notices: [Notice; 4],
}

pub(super) const CLOUD_STORAGE: Notice = Notice {
    purpose: "cloud_storage",
    version: "2026-12-18",
    title: "开启自动云备份前请阅读",
    third_party_host: None,
    sections: &[
        Section {
            title: "自动保存范围",
            text: "开启后，本机成功保存的完整作息（含标题、备注、具体时间及进行中计时）、账户资料与头像、外观参数与自定义背景图片、对比选项会自动备份到当前账号。会话凭证和开发样例不包含在内。",
        },
        Section {
            title: "云端处理",
            text: "服务器保留账号最新的一份加密快照，用于主动恢复。业务密文、包装密钥和密钥管理服务分别保存，授权服务器可解密。这是备份，不会自动恢复覆盖本机，不会自动向群体统计或AI模型发送数据。",
        },
        Section {
            title: "你的选择",
            text: "可随时暂停自动备份并保留云端副本，也可单独删除云端备份。删除会同时暂停，避免立即重传。本机数据保留。断网或版本冲突时保留本机，云端恢复与覆盖由你决定。",
        },
    ],
};

pub(super) async fn notices(State(state): State<AppState>) -> Json<Notices> {
    let analysis = Notice {
        third_party_host: state
            .routine_analysis
            .as_ref()
            .and_then(|provider| provider.host())
            .map(str::to_owned),
        ..ROUTINE_ANALYSIS
    };
    Json(Notices {
        notices: [EXCEL_EXPORT, ROUTINE_SYNC, analysis, CLOUD_STORAGE],
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Consent {
    purpose: String,
    version: String,
    accepted: bool,
}

pub(super) fn require_consent(consent: Option<&Consent>, notice: &Notice) -> Result<(), ApiError> {
    consent
        .filter(|consent| {
            consent.accepted
                && consent.purpose == notice.purpose
                && consent.version == notice.version
        })
        .map(|_| ())
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::CONFLICT,
                "PRIVACY_CONSENT_REQUIRED",
                "请阅读当前隐私说明并确认本次发送",
            )
        })
}
