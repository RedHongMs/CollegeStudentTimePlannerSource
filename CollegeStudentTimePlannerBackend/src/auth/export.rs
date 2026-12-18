use axum::{
    Json,
    extract::rejection::JsonRejection,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use rust_xlsxwriter::{Format, Workbook, XlsxError};
use serde::Deserialize;
use time_planner_backend::events::{Category, EventRecord, Source, Status};

use super::{ApiError, privacy};

pub(super) const MAX_BODY_BYTES: usize = 2 * 1024 * 1024;
const MAX_EVENTS: usize = 5_000;
const XLSX_CONTENT_TYPE: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ExportRequest {
    events: Vec<EventRecord>,
    consent: Option<privacy::Consent>,
}

pub(super) async fn download(
    request: Result<Json<ExportRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let Json(request) = request.map_err(|rejection| {
        if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE {
            return ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "EXPORT_TOO_LARGE",
                "单次导出的请求不能超过 2 MiB",
            );
        }

        ApiError::new(
            StatusCode::BAD_REQUEST,
            "INVALID_EXPORT_REQUEST",
            "请提交有效的作息记录列表",
        )
    })?;
    privacy::require_consent(request.consent.as_ref(), &privacy::EXCEL_EXPORT)?;
    if request.events.len() > MAX_EVENTS {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "EXPORT_TOO_LARGE",
            "单次最多导出 5000 条记录",
        ));
    }

    let durations = request
        .events
        .iter()
        .map(EventRecord::duration_millis)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| {
            ApiError::new(
                StatusCode::BAD_REQUEST,
                "INVALID_EXPORT_REQUEST",
                "列表中包含无效的作息记录",
            )
        })?;

    let failed = || {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "EXPORT_FAILED",
            "暂时无法生成 Excel 文件",
        )
    };
    let workbook = tokio::task::spawn_blocking(move || workbook(&request.events, &durations))
        .await
        .map_err(|_| failed())?
        .map_err(|_| failed())?;

    Ok((
        [
            (header::CONTENT_TYPE, XLSX_CONTENT_TYPE),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"activity-records.xlsx\"",
            ),
        ],
        workbook,
    )
        .into_response())
}

fn workbook(events: &[EventRecord], durations: &[Option<i64>]) -> Result<Vec<u8>, XlsxError> {
    let mut workbook = Workbook::new();
    let sheet = workbook.add_worksheet().set_name("作息记录")?;
    let header_format = Format::new().set_bold();
    sheet.set_freeze_panes(1, 0)?;
    for (column, (label, width)) in [
        ("标题", 28),
        ("类别", 14),
        ("开始时间", 30),
        ("结束时间", 30),
        ("时长（秒）", 16),
        ("记录方式", 14),
        ("状态", 14),
        ("备注", 42),
    ]
    .into_iter()
    .enumerate()
    {
        sheet.write_string_with_format(0, column as u16, label, &header_format)?;
        sheet.set_column_width(column as u16, width)?;
    }

    for (index, (event, duration)) in events.iter().zip(durations).enumerate() {
        let row = (index + 1) as u32;
        let category = match event.category {
            Category::Sleep => "睡眠与休息",
            Category::Meals => "饮食",
            Category::Education => "学习",
            Category::Work => "工作",
            Category::Household => "家务与照料",
            Category::Exercise => "运动",
            Category::Leisure => "休闲",
            Category::Travel => "出行",
            Category::Health => "医疗与个人护理",
            Category::Social => "社交与志愿",
            Category::UnpaidWork => "无偿劳动",
            Category::Personal => "其他日常生活",
            Category::Other => "其他",
        };
        let source = match event.source {
            Source::Manual => "手动填报",
            Source::Timer => "计时",
        };
        let status = match event.status {
            Status::InProgress => "进行中",
            Status::Completed => "已完成",
        };

        sheet.write_string(row, 0, &event.title)?;
        sheet.write_string(row, 1, category)?;
        sheet.write_string(row, 2, &event.actual.start_at)?;
        if let Some(end) = &event.actual.end_at {
            sheet.write_string(row, 3, end)?;
        }
        if let Some(milliseconds) = duration {
            sheet.write_number(row, 4, *milliseconds as f64 / 1000.0)?;
        }
        sheet.write_string(row, 5, source)?;
        sheet.write_string(row, 6, status)?;
        if let Some(note) = &event.note {
            sheet.write_string(row, 7, note)?;
        }
    }

    workbook.save_to_buffer()
}
