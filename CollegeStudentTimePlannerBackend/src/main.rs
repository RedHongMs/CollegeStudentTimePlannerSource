mod auth;

use std::{env, io, time::Duration};

use sqlx::mysql::{MySqlConnectOptions, MySqlPoolOptions};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    dotenvy::dotenv().ok();
    let database_options = MySqlConnectOptions::new()
        .host(&env::var("MYSQL_HOST").unwrap_or_else(|_| "127.0.0.1".into()))
        .port(
            env::var("MYSQL_PORT")
                .unwrap_or_else(|_| "3306".into())
                .parse()?,
        )
        .database(&required_env("MYSQL_DATABASE")?)
        .username(&required_env("MYSQL_USER")?)
        .password(&required_env("MYSQL_PASSWORD")?);
    let pool = MySqlPoolOptions::new()
        .max_connections(5)
        .acquire_timeout(Duration::from_secs(5))
        .connect_with(database_options)
        .await
        .map_err(|_| io::Error::other("Cannot connect to MySQL; check local configuration"))?;
    sqlx::migrate!().run(&pool).await?;

    // Only configured in the container environment; existing local identity-only runs still work.
    let encrypted_store = if let Ok(key_host) = env::var("KEY_MYSQL_HOST") {
        let key_options = MySqlConnectOptions::new()
            .host(&key_host)
            .port(
                env::var("KEY_MYSQL_PORT")
                    .unwrap_or_else(|_| "3306".into())
                    .parse()?,
            )
            .database(&required_env("KEY_MYSQL_DATABASE")?)
            .username(&required_env("KEY_MYSQL_USER")?)
            .password(&required_env("KEY_MYSQL_PASSWORD")?);
        let key_pool = MySqlPoolOptions::new()
            .max_connections(3)
            .acquire_timeout(Duration::from_secs(5))
            .connect_with(key_options)
            .await
            .map_err(|_| io::Error::other("Cannot connect to key database"))?;
        time_planner_backend::storage::migrate_keys(&key_pool).await?;
        let token_file = required_env("VAULT_TOKEN_FILE")?;
        let vault_token = zeroize::Zeroizing::new(std::fs::read_to_string(token_file)?);
        let vault = time_planner_backend::storage::VaultTransit::new(
            required_env("VAULT_ADDR")?,
            &vault_token,
        )?;
        let renewable = vault.clone();
        tokio::spawn(async move {
            loop {
                if renewable.renew_token().await.is_err() {
                    eprintln!(
                        "Key service unavailable or sealed; encrypted operations remain unavailable"
                    );
                }
                tokio::time::sleep(Duration::from_secs(3600)).await;
            }
        });
        Some(time_planner_backend::storage::EncryptedStore::new(
            pool.clone(),
            key_pool,
            vault,
        ))
    } else {
        None
    };

    let state = auth::AppState::new(
        pool,
        env::var("WECHAT_APP_ID").unwrap_or_default(),
        env::var("WECHAT_APP_SECRET").unwrap_or_default(),
    )?
    .with_session_secret(&zeroize::Zeroizing::new(required_env("AUTH_SIGNING_KEY")?))?
    .with_wechat_endpoint(
        &env::var("WECHAT_SESSION_URL").unwrap_or_else(|_| auth::WECHAT_ENDPOINT.into()),
    )?
    .with_routine_analysis()?
    .with_cloud_store(encrypted_store);
    let bind_address = env::var("BIND_ADDR").unwrap_or_else(|_| "127.0.0.1:3000".into());
    let listener = tokio::net::TcpListener::bind(&bind_address).await?;
    println!("Backend listening on {bind_address}");
    axum::serve(listener, auth::router(state))
        .with_graceful_shutdown(async {
            tokio::signal::ctrl_c().await.ok();
        })
        .await?;
    Ok(())
}

fn required_env(name: &str) -> Result<String, io::Error> {
    env::var(name)
        .ok()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| io::Error::other(format!("Missing environment variable: {name}")))
}
