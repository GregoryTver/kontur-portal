# Образ учебного клиентского портала «Контур».
#
# Особенность проекта: server.py слушает ТОЛЬКО 127.0.0.1 (строка 701), а менять
# его нельзя. Внутри контейнера 127.0.0.1 — это его собственный loopback, снаружи
# он недоступен. Поэтому мост делает socat: принимает соединения на порту 8080 и
# передаёт их на 127.0.0.1:8775.
#
# Портал остаётся на порту 8775, поэтому проверка Host и Origin в server.py
# (строки 280 и 284) по-прежнему совпадает с http://127.0.0.1:8775 — снаружи порт
# публикуется как 8775, и браузер обращается ровно по этому адресу.
FROM python:3.12-slim

# socat — крошечный форвардер портов. Больше ничего доустанавливать не нужно:
# сервер использует только стандартную библиотеку Python.
RUN apt-get update && apt-get install -y --no-install-recommends socat && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# В образ попадает ТОЛЬКО код. База runtime, __pycache__ и .env исключены
# через .dockerignore: пароли и данные портала в образ не попадают.
COPY server.py /app/server.py
COPY web/ /app/web/

ENV PYTHONUNBUFFERED=1

# Данные подключаются томом, а не пекутся в образ.
RUN mkdir -p /data
VOLUME ["/data"]

# 8080 — порт socat внутри контейнера. Снаружи он публикуется как 8775.
EXPOSE 8080

# Проверка живости: запрос к порталу изнутри, с правильным Host.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8775/', timeout=4).status == 200 else 1)"

# socat уходит в фон, а портал остаётся главным процессом (exec) — тогда Ctrl+C
# и docker stop корректно его останавливают.
CMD ["sh", "-c", "socat TCP-LISTEN:8080,fork,reuseaddr TCP:127.0.0.1:8775 & exec python /app/server.py --port 8775 --data-dir /data"]
