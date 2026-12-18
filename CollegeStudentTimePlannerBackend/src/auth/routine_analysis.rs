use std::{collections::BTreeMap, env, io, time::Duration};

use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use super::{ApiError, AppState, identity, privacy, routine_sync};
use routine_sync::{CATEGORIES, SyncScope};

const PROMPT: &str = include_str!("routine_analysis_prompt.md");
const MAX_BODY_BYTES: usize = 16 * 1024;
const MAX_UPSTREAM_BYTES: usize = 64 * 1024;

pub(super) struct Provider {
    client: reqwest::Client,
    url: reqwest::Url,
    model: String,
    api_key: Zeroizing<String>,
    requests: Semaphore,
}

impl Provider {
    pub(super) fn host(&self) -> Option<&str> {
        self.url.host_str()
    }

    pub(super) fn from_env() -> Result<Option<Self>, io::Error> {
        let url = env::var("AI_ANALYSIS_URL").unwrap_or_default();
        let model = env::var("AI_ANALYSIS_MODEL").unwrap_or_default();
        let key = Zeroizing::new(env::var("AI_ANALYSIS_API_KEY").unwrap_or_default());
        if url.trim().is_empty() && model.trim().is_empty() && key.trim().is_empty() {
            return Ok(None);
        }

        let invalid_url = || {
            io::Error::other(
                "AI_ANALYSIS_URL must be a full HTTPS endpoint without credentials, query or fragment",
            )
        };
        let url = reqwest::Url::parse(url.trim()).map_err(|_| invalid_url())?;
        if url.scheme() != "https"
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(invalid_url());
        }
        if model.trim().is_empty() || key.trim().is_empty() {
            return Err(io::Error::other(
                "Set AI_ANALYSIS_MODEL and AI_ANALYSIS_API_KEY with AI_ANALYSIS_URL",
            ));
        }
        Self::new(url, model.trim().into(), key).map(Some)
    }

    fn new(
        url: reqwest::Url,
        model: String,
        api_key: Zeroizing<String>,
    ) -> Result<Self, io::Error> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(50))
            .connect_timeout(Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| io::Error::other("Could not initialize the AI analysis HTTP client"))?;
        Ok(Self {
            client,
            url,
            model,
            api_key,
            requests: Semaphore::new(4),
        })
    }

    async fn analyze(&self, input: &ModelInput<'_>) -> Result<Analysis, ApiError> {
        let _permit = self.requests.try_acquire().map_err(|_| busy())?;
        let dataset = serde_json::to_string(input).map_err(|_| upstream_error())?;
        let mut body = json!({
            "model": self.model,
            "messages": [
                {"role": "system", "content": PROMPT},
                {"role": "user", "content": dataset}
            ],
            "response_format": {"type": "json_object"},
            "max_tokens": 5000
        });
        if self.url.host_str() == Some("api.deepseek.com") {
            body["thinking"] = json!({"type": "disabled"});
        }
        let mut response = self
            .client
            .post(self.url.clone())
            .bearer_auth(self.api_key.trim())
            .json(&body)
            .send()
            .await
            .map_err(request_failed)?;
        if response.status() == StatusCode::TOO_MANY_REQUESTS {
            return Err(busy());
        }
        if !response.status().is_success() {
            return Err(upstream_error());
        }

        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(request_failed)? {
            if chunk.len() > MAX_UPSTREAM_BYTES - bytes.len() {
                return Err(upstream_error());
            }
            bytes.extend_from_slice(&chunk);
        }
        let response: Completions = serde_json::from_slice(&bytes).map_err(|_| upstream_error())?;
        let content = response
            .choices
            .into_iter()
            .next()
            .and_then(|choice| choice.message.content)
            .ok_or_else(upstream_error)?;
        let analysis: Analysis = serde_json::from_str(&content).map_err(|_| upstream_error())?;
        analysis.validate(input)?;
        Ok(analysis)
    }
}

pub(super) fn routes() -> Router<AppState> {
    let scoped = |path, scope| {
        Router::new()
            .route(
                path,
                post(analyze).layer(DefaultBodyLimit::max(MAX_BODY_BYTES)),
            )
            .layer(Extension(scope))
    };
    scoped("/api/routine-analysis", SyncScope::PRODUCTION)
        .merge(scoped("/api/routine-analysis-dev", SyncScope::DEVELOPMENT))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AnalysisRequest {
    consent: Option<privacy::Consent>,
    personal: PersonalSummary,
    survey: Option<SurveySummary>,
    #[serde(default)]
    include_group: bool,
    patterns: Option<Patterns>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PersonalSummary {
    recorded_days: u32,
    coverage_minutes_per_day: f64,
    minutes_by_category: BTreeMap<String, f64>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SurveySummary {
    label: String,
    minutes_by_category: BTreeMap<String, f64>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Patterns {
    window_days: u32,
    items: Vec<Pattern>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Pattern {
    category: String,
    active_days: u32,
    segment_count: u32,
    mean_minutes_per_active_day: f64,
    duration_std_dev_minutes: f64,
    typical_start_minute: Option<u32>,
    start_spread_minutes: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PatternAssessment<'a> {
    category: &'a str,
    frequency: &'static str,
    timing: &'static str,
}

impl Patterns {
    fn validate(&self, personal: &PersonalSummary) -> Result<(), ApiError> {
        let mut seen = std::collections::BTreeSet::new();
        if self.window_days != 7 || self.items.len() > CATEGORIES.len() {
            return Err(invalid_data());
        }
        for item in &self.items {
            let total = personal
                .minutes_by_category
                .get(&item.category)
                .copied()
                .unwrap_or(0.0)
                * f64::from(personal.recorded_days);
            let timing_valid = match (item.typical_start_minute, item.start_spread_minutes) {
                (None, None) => true,
                (Some(start), Some(spread)) => {
                    item.active_days >= 3
                        && start < 1440
                        && start % 30 == 0
                        && (0.0..=720.0).contains(&spread)
                }
                _ => false,
            };
            if total <= 0.0
                || !CATEGORIES.contains(&item.category.as_str())
                || !seen.insert(&item.category)
                || item.active_days == 0
                || item.active_days > personal.recorded_days
                || item.segment_count < item.active_days
                || item.segment_count > 100_000
                || !(0.0..=1440.0).contains(&item.mean_minutes_per_active_day)
                || item.mean_minutes_per_active_day == 0.0
                || !(0.0..=720.0).contains(&item.duration_std_dev_minutes)
                || (item.mean_minutes_per_active_day * f64::from(item.active_days) - total).abs()
                    > 0.200_001
                || !timing_valid
            {
                return Err(invalid_data());
            }
        }
        Ok(())
    }

    fn assessments(&self) -> Vec<PatternAssessment<'_>> {
        self.items
            .iter()
            .map(|item| PatternAssessment {
                category: &item.category,
                frequency: if item.active_days >= 3 {
                    "多日出现"
                } else {
                    "出现天数较少"
                },
                timing: match item.start_spread_minutes {
                    Some(spread) if spread <= 60.0 => "主要片段起始时段较集中",
                    Some(_) => "主要片段起始时段有波动",
                    None => "起始时段证据不足",
                },
            })
            .collect()
    }
}

#[derive(Serialize)]
struct ModelInput<'a> {
    personal: &'a PersonalSummary,
    patterns: Option<&'a Patterns>,
    #[serde(rename = "patternAssessments")]
    pattern_assessments: Vec<PatternAssessment<'a>>,
    survey: Option<&'a SurveySummary>,
    group: Option<&'a routine_sync::Summary>,
    development: bool,
    comparisons: Vec<Comparison<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Comparison<'a> {
    category: &'a str,
    reference: &'static str,
    personal_minutes: f64,
    reference_minutes: f64,
    difference_minutes: f64,
    direction: &'static str,
}

impl<'a> Comparison<'a> {
    fn new(category: &'a str, reference: &'static str, personal: f64, value: f64) -> Self {
        let difference = ((personal - value) * 100.0).round() / 100.0;
        Self {
            category,
            reference,
            personal_minutes: personal,
            reference_minutes: value,
            difference_minutes: difference.abs(),
            direction: if difference < 0.0 {
                "本人已记时长较少"
            } else if difference > 0.0 {
                "本人已记时长较多"
            } else {
                "时长相同"
            },
        }
    }
}

#[derive(Deserialize)]
struct Completions {
    choices: Vec<Choice>,
}

#[derive(Deserialize)]
struct Choice {
    message: Message,
}

#[derive(Deserialize)]
struct Message {
    content: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Analysis {
    schema_version: u32,
    category_analysis: Vec<CategoryAnalysis>,
    regularity_analysis: Vec<RegularityAnalysis>,
    reference_analysis: Vec<ReferenceAnalysis>,
    summary: String,
    observations: Vec<String>,
    suggestions: Vec<String>,
    limitations: Vec<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct CategoryAnalysis {
    category: String,
    observation: String,
    suggestion: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct RegularityAnalysis {
    category: String,
    observation: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ReferenceAnalysis {
    reference: String,
    observation: String,
}

impl Analysis {
    fn validate(&self, input: &ModelInput<'_>) -> Result<(), ApiError> {
        let valid_text = |text: &str| !text.trim().is_empty() && text.chars().count() <= 600;
        if !valid_text(&self.summary)
            || [&self.observations, &self.suggestions, &self.limitations]
                .into_iter()
                .any(|items| items.len() > 5 || items.iter().any(|item| !valid_text(item)))
        {
            return Err(upstream_error());
        }
        use std::collections::BTreeSet;
        let wanted: BTreeSet<&str> = input
            .personal
            .minutes_by_category
            .iter()
            .filter(|(_, value)| **value > 0.0)
            .map(|(category, _)| category.as_str())
            .collect();
        let categories: BTreeSet<&str> = self
            .category_analysis
            .iter()
            .map(|row| row.category.as_str())
            .collect();
        let pattern_categories: BTreeSet<&str> = input
            .patterns
            .into_iter()
            .flat_map(|p| &p.items)
            .map(|row| row.category.as_str())
            .collect();
        let regularity: BTreeSet<&str> = self
            .regularity_analysis
            .iter()
            .map(|row| row.category.as_str())
            .collect();
        let references: BTreeSet<&str> = input
            .comparisons
            .iter()
            .map(|row| {
                if row.reference == "公开调查" {
                    "survey"
                } else {
                    "group"
                }
            })
            .collect();
        let actual_references: BTreeSet<&str> = self
            .reference_analysis
            .iter()
            .map(|row| row.reference.as_str())
            .collect();
        if self.schema_version != 2
            || categories != wanted
            || categories.len() != self.category_analysis.len()
            || regularity != pattern_categories
            || regularity.len() != self.regularity_analysis.len()
            || references != actual_references
            || actual_references.len() != self.reference_analysis.len()
            || self
                .category_analysis
                .iter()
                .any(|row| !valid_text(&row.observation) || !valid_text(&row.suggestion))
            || self
                .regularity_analysis
                .iter()
                .any(|row| !valid_text(&row.observation))
            || self
                .reference_analysis
                .iter()
                .any(|row| !valid_text(&row.observation))
        {
            return Err(upstream_error());
        }
        Ok(())
    }
}

impl AnalysisRequest {
    fn validate(&self) -> Result<(), ApiError> {
        fn valid_minutes(value: f64) -> bool {
            (0.0..=1440.0).contains(&value)
        }

        let personal = &self.personal;
        let covered = personal.coverage_minutes_per_day;
        let total: f64 = personal.minutes_by_category.values().sum();
        if !(1..=7).contains(&personal.recorded_days)
            || !valid_minutes(covered)
            || covered == 0.0
            || total <= 0.0
            || (total - covered).abs() > 0.070_001
            || personal
                .minutes_by_category
                .iter()
                .any(|(category, &minutes)| {
                    !CATEGORIES.contains(&category.as_str()) || !valid_minutes(minutes)
                })
        {
            return Err(invalid_data());
        }
        if let Some(survey) = &self.survey {
            if survey.label.trim().is_empty()
                || survey.label.chars().count() > 240
                || survey.minutes_by_category.is_empty()
                || survey
                    .minutes_by_category
                    .iter()
                    .any(|(category, &minutes)| {
                        !(CATEGORIES.contains(&category.as_str()) || category == "work_study")
                            || !valid_minutes(minutes)
                    })
            {
                return Err(invalid_data());
            }
        }
        if let Some(patterns) = &self.patterns {
            patterns.validate(personal)?;
        }
        Ok(())
    }
}

async fn analyze(
    State(state): State<AppState>,
    Extension(scope): Extension<SyncScope>,
    headers: HeaderMap,
    request: Result<Json<AnalysisRequest>, JsonRejection>,
) -> Result<Json<Analysis>, ApiError> {
    // Caddy overwrites X-Forwarded-Proto. The cloud overlay publishes only Caddy.
    if scope == SyncScope::PRODUCTION
        && headers
            .get("x-forwarded-proto")
            .is_some_and(|proto| proto == "http")
    {
        return Err(ApiError::new(
            StatusCode::UPGRADE_REQUIRED,
            "ROUTINE_ANALYSIS_HTTPS_REQUIRED",
            "个人作息分析请使用 HTTPS 接口",
        ));
    }
    identity(&state, &headers).await?;
    let Json(request) = request.map_err(|error| {
        if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
            return ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "ROUTINE_ANALYSIS_TOO_LARGE",
                "分析摘要不能超过 16 KiB",
            );
        }
        invalid_data()
    })?;
    privacy::require_consent(request.consent.as_ref(), &privacy::ROUTINE_ANALYSIS)?;
    request.validate()?;

    let provider = state.routine_analysis.as_ref().ok_or_else(|| {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "ROUTINE_ANALYSIS_NOT_CONFIGURED",
            "AI 作息分析服务尚未配置",
        )
    })?;
    let group = if request.include_group {
        Some(routine_sync::aggregate(&state, scope).await?)
    } else {
        None
    };
    let personal = &request.personal.minutes_by_category;
    let mut comparisons = Vec::new();
    if let Some(survey) = &request.survey {
        for (category, &value) in &survey.minutes_by_category {
            let minutes = if category == "work_study" {
                match (personal.get("work"), personal.get("education")) {
                    (None, None) => None,
                    (work, education) => Some(work.unwrap_or(&0.0) + education.unwrap_or(&0.0)),
                }
            } else {
                personal.get(category).copied()
            };
            if let Some(minutes) = minutes {
                comparisons.push(Comparison::new(category, "公开调查", minutes, value));
            }
        }
    }
    if let Some(group) = &group {
        for row in &group.rows {
            if let Some(&minutes) = personal.get(&row.category) {
                comparisons.push(Comparison::new(
                    &row.category,
                    "小程序群体",
                    minutes,
                    row.minutes_per_day,
                ));
            }
        }
    }
    let input = ModelInput {
        personal: &request.personal,
        patterns: request.patterns.as_ref(),
        pattern_assessments: request
            .patterns
            .as_ref()
            .map_or_else(Vec::new, Patterns::assessments),
        survey: request.survey.as_ref(),
        group: group.as_ref(),
        development: scope == SyncScope::DEVELOPMENT,
        comparisons,
    };
    provider.analyze(&input).await.map(Json)
}

fn invalid_data() -> ApiError {
    ApiError::new(
        StatusCode::BAD_REQUEST,
        "INVALID_ROUTINE_ANALYSIS_DATA",
        "请提交一致的分类日均、规律摘要及可选参照数据",
    )
}

fn busy() -> ApiError {
    ApiError::new(
        StatusCode::TOO_MANY_REQUESTS,
        "ROUTINE_ANALYSIS_BUSY",
        "AI 作息分析服务繁忙，请稍后重试",
    )
}

fn upstream_error() -> ApiError {
    ApiError::new(
        StatusCode::BAD_GATEWAY,
        "ROUTINE_ANALYSIS_UPSTREAM_ERROR",
        "模型服务暂时无法生成有效分析，请稍后重试",
    )
}

fn request_failed(error: reqwest::Error) -> ApiError {
    if error.is_timeout() {
        return ApiError::new(
            StatusCode::GATEWAY_TIMEOUT,
            "ROUTINE_ANALYSIS_TIMEOUT",
            "AI 作息分析超时，请稍后重试",
        );
    }
    upstream_error()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::Body, http::Request};
    use serde_json::Value;
    use tower::ServiceExt;

    fn sample() -> Value {
        json!({
            "consent": {"purpose": "routine_analysis", "version": "2026-12-18", "accepted": true},
            "personal": {"recordedDays": 3, "coverageMinutesPerDay": 630.0,
                "minutesByCategory": {"sleep": 480.0, "education": 150.0}},
            "survey": {"label": "2024 年中国调查", "minutesByCategory": {"work_study": 210.0}},
            "includeGroup": true
        })
    }

    #[test]
    fn accepts_only_consistent_period_statistics() {
        let valid: AnalysisRequest = serde_json::from_value(sample()).unwrap();
        assert!(valid.validate().is_ok());
        for (field, value) in [
            ("recordedDays", json!(8)),
            ("recordedDays", json!(0)),
            ("coverageMinutesPerDay", json!(0)),
            ("coverageMinutesPerDay", json!(631)),
            ("minutesByCategory", json!({"work_study": 630})),
            ("minutesByCategory", json!({"education": -10, "sleep": 640})),
        ] {
            let mut body = sample();
            body["personal"][field] = value;
            let body: AnalysisRequest = serde_json::from_value(body).unwrap();
            assert!(body.validate().is_err());
        }
        let mut body = sample();
        body["personal"]["title"] = json!("identifying event text");
        assert!(serde_json::from_value::<AnalysisRequest>(body).is_err());
    }

    #[test]
    fn pattern_statistics_share_the_personal_denominator_and_bound_timing() {
        let mut body = sample();
        body["patterns"] = json!({"windowDays":7,"items":[{
            "category":"sleep","activeDays":3,"segmentCount":4,
            "meanMinutesPerActiveDay":480.0,"durationStdDevMinutes":10.0,
            "typicalStartMinute":1410,"startSpreadMinutes":20.0
        }]});
        let valid: AnalysisRequest = serde_json::from_value(body.clone()).unwrap();
        assert!(valid.validate().is_ok());
        let patterns = valid.patterns.as_ref().unwrap();
        assert_eq!(patterns.assessments()[0].timing, "主要片段起始时段较集中");
        for (field, value) in [
            ("category", json!("work_study")),
            ("activeDays", json!(4)),
            ("segmentCount", json!(2)),
            ("segmentCount", json!(100001)),
            ("meanMinutesPerActiveDay", json!(479.0)),
            ("durationStdDevMinutes", json!(-1)),
            ("durationStdDevMinutes", json!(721)),
            ("typicalStartMinute", json!(1420)),
            ("typicalStartMinute", json!(1440)),
            ("startSpreadMinutes", json!(721)),
            ("startSpreadMinutes", Value::Null),
        ] {
            let mut invalid = body.clone();
            invalid["patterns"]["items"][0][field] = value;
            assert!(
                serde_json::from_value::<AnalysisRequest>(invalid)
                    .unwrap()
                    .validate()
                    .is_err(),
                "{field}"
            );
        }
        let mut duplicates = body.clone();
        let row = duplicates["patterns"]["items"][0].clone();
        duplicates["patterns"]["items"]
            .as_array_mut()
            .unwrap()
            .push(row);
        assert!(
            serde_json::from_value::<AnalysisRequest>(duplicates)
                .unwrap()
                .validate()
                .is_err()
        );
        body["patterns"]["items"][0]["typicalStartMinute"] = Value::Null;
        body["patterns"]["items"][0]["startSpreadMinutes"] = Value::Null;
        assert!(
            serde_json::from_value::<AnalysisRequest>(body.clone())
                .unwrap()
                .validate()
                .is_ok()
        );
        body["patterns"]["items"][0]["startAt"] = json!("private raw timestamp");
        assert!(serde_json::from_value::<AnalysisRequest>(body).is_err());
    }

    #[tokio::test]
    async fn model_request_contains_only_context_and_parses_a_structured_report() {
        let expected = json!({
            "schemaVersion": 2,
            "categoryAnalysis": [
                {"category":"sleep","observation":"睡眠日均480分钟。","suggestion":"继续补充记录。"},
                {"category":"education","observation":"学习日均150分钟。","suggestion":"检查遗漏时段。"}
            ],
            "regularityAnalysis": [{"category":"sleep","observation":"3个活跃日主要片段起始时段较集中。"}],
            "referenceAnalysis": [{"reference":"survey","observation":"已记睡眠较调查少106分钟。"}],
            "summary": "有效记录日的学习日均为 150 分钟。",
            "observations": ["睡眠占已记录时间的主要部分。"],
            "suggestions": ["记录遗漏的学习及休闲时段。"],
            "limitations": ["只有三个有效记录日。"]
        });
        let captured = expected.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let upstream = Router::new().route(
            "/completion",
            post(
                move |headers: HeaderMap, Json(body): Json<Value>| async move {
                    assert_eq!(headers["authorization"], "Bearer mock-model-key");
                    assert_eq!(body["model"], "mock-model");
                    assert_eq!(body["messages"][0]["content"], PROMPT);
                    assert_eq!(body["response_format"]["type"], "json_object");
                    let input: Value =
                        serde_json::from_str(body["messages"][1]["content"].as_str().unwrap())
                            .unwrap();
                    assert_eq!(input["personal"], sample()["personal"]);
                    assert_eq!(input["survey"], sample()["survey"]);
                    assert!(input["group"].is_null());
                    assert_eq!(input["patterns"]["items"][0]["activeDays"], 3);
                    assert_eq!(input["patternAssessments"][0]["frequency"], "多日出现");
                    assert_eq!(
                        input["patternAssessments"][0]["timing"],
                        "主要片段起始时段较集中"
                    );
                    assert_eq!(input["development"], true);
                    assert_eq!(input["comparisons"][0]["differenceMinutes"], 106.0);
                    assert_eq!(input["comparisons"][0]["direction"], "本人已记时长较少");
                    assert!(input.get("consent").is_none());
                    assert!(input.get("userId").is_none());
                    Json(json!({"choices": [{"message": {"content": captured.to_string()}}]}))
                },
            ),
        );
        let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
        let provider = Provider::new(
            reqwest::Url::parse(&format!("http://{address}/completion")).unwrap(),
            "mock-model".into(),
            Zeroizing::new("mock-model-key".into()),
        )
        .unwrap();
        let mut request_body = sample();
        request_body["patterns"] = json!({"windowDays":7,"items":[{
            "category":"sleep","activeDays":3,"segmentCount":4,
            "meanMinutesPerActiveDay":480.0,"durationStdDevMinutes":10.0,
            "typicalStartMinute":1410,"startSpreadMinutes":20.0
        }]});
        let request: AnalysisRequest = serde_json::from_value(request_body).unwrap();
        let input = ModelInput {
            personal: &request.personal,
            patterns: request.patterns.as_ref(),
            pattern_assessments: request
                .patterns
                .as_ref()
                .map_or_else(Vec::new, Patterns::assessments),
            survey: request.survey.as_ref(),
            group: None,
            development: true,
            comparisons: vec![Comparison::new("sleep", "公开调查", 480.0, 586.0)],
        };
        let report = provider
            .analyze(&input)
            .await
            .ok()
            .expect("valid model output");
        assert_eq!(serde_json::to_value(report).unwrap(), expected);
        for (field, value) in [
            ("schemaVersion", json!(1)),
            ("categoryAnalysis", json!([])),
            (
                "regularityAnalysis",
                json!([{"category":"work","observation":"invented pattern"}]),
            ),
            (
                "referenceAnalysis",
                json!([{"reference":"group","observation":"invented reference"}]),
            ),
        ] {
            let mut invalid = expected.clone();
            invalid[field] = value;
            assert!(
                serde_json::from_value::<Analysis>(invalid)
                    .unwrap()
                    .validate(&input)
                    .is_err()
            );
        }
        assert!(serde_json::from_value::<Analysis>(json!({"summary": "missing arrays"})).is_err());
        server.abort();
    }

    #[tokio::test]
    async fn analysis_routes_require_a_session_and_production_https() {
        let pool = sqlx::mysql::MySqlPoolOptions::new()
            .connect_lazy("mysql://test:test@127.0.0.1/test")
            .unwrap();
        let state = AppState::new(pool, "test-app".into(), "test-secret".into())
            .unwrap()
            .with_session_secret(&"a".repeat(64))
            .unwrap();
        let app = super::super::router(state);
        for (path, protocol, status) in [
            ("/api/routine-analysis", "https", StatusCode::UNAUTHORIZED),
            (
                "/api/routine-analysis",
                "http",
                StatusCode::UPGRADE_REQUIRED,
            ),
            (
                "/api/routine-analysis-dev",
                "http",
                StatusCode::UNAUTHORIZED,
            ),
        ] {
            let response = app
                .clone()
                .oneshot(
                    Request::post(path)
                        .header("content-type", "application/json")
                        .header("x-forwarded-proto", protocol)
                        .body(Body::from(sample().to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), status);
        }
    }
}
