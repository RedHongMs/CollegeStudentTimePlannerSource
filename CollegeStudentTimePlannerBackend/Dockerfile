FROM rust:1-bookworm AS builder
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY src ./src
COPY migrations ./migrations
COPY key-migrations ./key-migrations
COPY tests ./tests
COPY schemas ./schemas
RUN cargo test --locked --release && cargo build --locked --release

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=builder /app/target/release/CollegeStudentTimePlannerBackend /usr/local/bin/time-planner-backend
USER 10001:10001
EXPOSE 3000
CMD ["time-planner-backend"]
