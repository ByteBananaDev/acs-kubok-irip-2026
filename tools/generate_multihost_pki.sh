#!/usr/bin/env bash
set -Eeuo pipefail
if [ "$#" -lt 4 ] || [ $((($#-1)%2)) -ne 0 ]; then
  echo "Usage: $0 OUTPUT_DIR NODE_ID HOST_OR_IP [NODE_ID HOST_OR_IP ...]" >&2
  exit 2
fi
OUT=$1; shift
mkdir -p "$OUT"
umask 077
CA_KEY="$OUT/ca.key"; CA_CERT="$OUT/ca.crt"
if [ ! -f "$CA_KEY" ] || [ ! -f "$CA_CERT" ]; then
  openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -sha256 \
    -subj "/CN=ACS MULTIHOST Root CA" \
    -addext "basicConstraints=critical,CA:TRUE" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -keyout "$CA_KEY" -out "$CA_CERT"
fi
while [ "$#" -gt 0 ]; do
  NODE=$1; HOST=$2; shift 2
  DIR="$OUT/$NODE"; mkdir -p "$DIR"
  TYPE="DNS"; [[ "$HOST" =~ ^[0-9a-fA-F:.]+$ ]] && TYPE="IP"
  cat > "$DIR/ext.cnf" <<EOF
subjectAltName=$TYPE:$HOST,DNS:$NODE
extendedKeyUsage=serverAuth,clientAuth
keyUsage=critical,digitalSignature,keyEncipherment
basicConstraints=critical,CA:FALSE
EOF
  openssl req -newkey rsa:2048 -nodes -sha256 -subj "/CN=$NODE" \
    -keyout "$DIR/node.key" -out "$DIR/node.csr"
  openssl x509 -req -in "$DIR/node.csr" -CA "$CA_CERT" -CAkey "$CA_KEY" -CAcreateserial \
    -days 365 -sha256 -extfile "$DIR/ext.cnf" -out "$DIR/node.crt"
  cp "$CA_CERT" "$DIR/ca.crt"
  chmod 600 "$DIR/node.key"
  rm -f "$DIR/node.csr" "$DIR/ext.cnf"
  echo "Created $NODE certificate for $HOST in $DIR"
done
echo "CA private key remains at $CA_KEY. Keep it offline and never copy it to nodes."
