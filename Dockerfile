# syntax=docker/dockerfile:1
FROM rust:1.100.1-trixie AS build
WORKDIR /work
RUN rustup target add wasm32-unknown-unknown \
 && cargo install wasm-pack --version 0.13.1 --locked
COPY mls-lab/ mls-lab/
COPY mls-web/ mls-web/
COPY server/Cargo.toml server/Cargo.lock server/
COPY server/src/ server/src/
RUN wasm-pack build mls-web --release --target web --out-dir pkg -- --locked \
 && test -s mls-web/pkg/pictorust_mls_web_bg.wasm
COPY src/main/resources/www/ src/main/resources/www/
COPY server/ server/
RUN --mount=type=cache,target=/work/server/target \
    cargo test --locked --manifest-path server/Cargo.toml --all-targets --features container \
 && cargo build --locked --manifest-path server/Cargo.toml --release --features container --bin pictochat-relay \
 && install -Dm755 server/target/release/pictochat-relay /out/pictochat-relay

FROM debian:trixie-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends curl \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/pictorust
ENV PICTORUST_MLS_ASSETS=/opt/pictorust/mls
COPY --from=build /out/pictochat-relay ./
COPY --from=build /work/mls-web/pkg/pictorust_mls_web.js /work/mls-web/pkg/pictorust_mls_web_bg.wasm ./mls/
USER 10001:10001
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=4s --start-period=5s --retries=3 \
    CMD ["curl","-fsS","--max-time","3","http://127.0.0.1:8787/mls/healthz"]
ENTRYPOINT ["/opt/pictorust/pictochat-relay"]
