# Append to the real application Dockerfile only for isolated tests.
FROM final AS disposable-staging
RUN apk add --no-cache postgresql redis chromium su-exec
RUN mkdir -p /tmp/ui-fixture && cd /tmp/ui-fixture && npm init -y >/dev/null && npm install --ignore-scripts --no-audit --no-fund playwright@1.57.0
COPY ./scripts/test-staging-http.mjs ./scripts/test-staging-http.mjs
COPY ./scripts/test-manager-staging-browser.mjs ./scripts/test-manager-staging-browser.mjs
COPY ./scripts/test-manager-campaign-editor-browser.mjs ./scripts/test-manager-campaign-editor-browser.mjs
COPY ./scripts/test-campaign-operator-browser.mjs ./scripts/test-campaign-operator-browser.mjs
COPY ./scripts/run-disposable-staging-gate.sh ./scripts/run-disposable-staging-gate.sh
RUN rm -f .env
ENV PLAYWRIGHT_FIXTURE_ROOT=/tmp/ui-fixture
ENV PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium
ENTRYPOINT ["/bin/bash", "/evolution/scripts/run-disposable-staging-gate.sh"]
