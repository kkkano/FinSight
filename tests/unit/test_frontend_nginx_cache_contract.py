from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
NGINX_CONFIG = ROOT / "frontend" / "nginx.conf"


def test_frontend_images_default_to_same_origin_api() -> None:
    dockerfile = (ROOT / "frontend" / "Dockerfile").read_text(encoding="utf-8")
    compose = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
    assert "ARG VITE_API_BASE_URL=" in dockerfile.splitlines()
    assert "VITE_API_BASE_URL: ${VITE_API_BASE_URL:-}" in compose
    assert "proxy_pass http://backend:8000;" in NGINX_CONFIG.read_text(encoding="utf-8")


def test_service_worker_leaves_api_requests_to_browser_cancellation() -> None:
    config = (ROOT / "frontend" / "vite.config.ts").read_text(encoding="utf-8")
    rules = config.split("runtimeCaching: [", 1)[1].split("urlPattern:")[1:]
    for rule in rules:
        matcher = rule.split("handler:", 1)[0]
        if "'/app-version.json'" not in matcher:
            assert "!url.pathname.startsWith('/api/')" in matcher


def test_service_worker_release_files_are_never_immutable() -> None:
    config = NGINX_CONFIG.read_text(encoding="utf-8")
    release_location = (
        "location ~ ^/(?:sw\\.js|registerSW\\.js|manifest\\.webmanifest|app-version\\.json)$"
    )

    release_offset = config.index(release_location)
    static_offset = config.index("location ~* \\.(js|css|png|jpg|jpeg|gif|ico|svg|woff2?)$")
    release_block_end = config.index("\n    }", release_offset)
    release_block = config[release_offset:release_block_end]

    assert release_offset < static_offset
    assert 'Cache-Control "no-cache, no-store, must-revalidate" always' in release_block
    assert "expires off;" in release_block


def test_index_html_is_never_cached() -> None:
    config = NGINX_CONFIG.read_text(encoding="utf-8")
    index_offset = config.index("location = /index.html")
    index_block_end = config.index("\n    }", index_offset)
    index_block = config[index_offset:index_block_end]

    assert 'Cache-Control "no-cache, no-store, must-revalidate" always' in index_block
    assert "expires off;" in index_block


def test_service_worker_registration_is_versioned_by_image_tag() -> None:
    vite_config = (ROOT / "frontend" / "vite.config.ts").read_text(encoding="utf-8")
    dockerfile = (ROOT / "frontend" / "Dockerfile").read_text(encoding="utf-8")
    compose = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")

    assert "process.env.FRONTEND_BUILD_ID" in vite_config
    assert (
        "const serviceWorkerUrl = `/sw.js?v=${encodeURIComponent(serviceWorkerBuildId)}`"
        in vite_config
    )
    assert "navigator.serviceWorker.register(${JSON.stringify(serviceWorkerUrl)}" in vite_config
    assert "injectRegister: false" in vite_config
    assert "ARG FRONTEND_BUILD_ID=local" in dockerfile
    tag = "${FRONTEND_IMAGE_TAG:-${IMAGE_TAG:-local}}"
    frontend = compose.split("\n  frontend:\n", 1)[1].split("\n  prediction-watchdog:", 1)[0]
    assert f"image: finsight-frontend:{tag}" in frontend
    assert f"FRONTEND_BUILD_ID: {tag}" in frontend
