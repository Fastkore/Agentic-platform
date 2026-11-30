FROM pytorch/pytorch:2.11.0-cuda12.8-cudnn9-runtime
ARG PYPI_INDEX=https://pypi.org/simple
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
RUN python -m venv --without-pip --system-site-packages /opt/dictation
ENV PATH=/opt/dictation/bin:${PATH}
RUN --mount=type=cache,target=/root/.cache/pip \
    PIP_INDEX_URL="$PYPI_INDEX" python -m pip install --timeout 90 fastapi==0.115.12 uvicorn==0.34.2 python-multipart==0.0.20 pydantic-settings==2.9.1 \
      faster-whisper==1.1.0 ctranslate2==4.8.0 av==18.1.0 requests==2.34.2 \
      'gigaam @ https://codeload.github.com/salute-developers/GigaAM/zip/e9bbf2e773eedd217c6f0d3b89b9728c41332b7d'
COPY --from=whisper_app /__init__.py /asr.py /auth.py /config.py /runtime.py /types.py ./app/
COPY deploy/dictation_service.py .
RUN install -d -o 1000 -g 1000 -m 0700 /dictation
USER 1000:1000
RUN python -c 'import dictation_service, gigaam'
