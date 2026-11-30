FROM pytorch/pytorch:2.11.0-cuda12.8-cudnn9-runtime
ARG PYPI_INDEX=https://pypi.org/simple
RUN python -m venv --without-pip --system-site-packages /opt/frida
ENV PATH=/opt/frida/bin:${PATH}
RUN --mount=type=cache,target=/root/.cache/pip PIP_INDEX_URL="$PYPI_INDEX" python -m pip install --timeout 90 \
    'sentence-transformers[image]==6.3.0' transformers==5.24.1 pypdfium2==4.30.0 fastapi==0.115.12 uvicorn==0.34.2
WORKDIR /app
COPY deploy/frida_service.py .
ENV HF_HUB_OFFLINE=1 HF_HOME=/tmp/huggingface XDG_CACHE_HOME=/tmp
USER 1000:1000
CMD ["python","-m","uvicorn","frida_service:app","--host","0.0.0.0","--port","8000","--no-access-log"]
