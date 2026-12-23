#!/bin/sh
# Creates the artifacts bucket with CORS (Trace Viewer, dashboard) and a retention lifecycle rule.
E="--endpoint-url http://s3:9000"
for i in $(seq 1 60); do aws $E s3api list-buckets >/dev/null 2>&1 && break; sleep 1; done
aws $E s3api head-bucket --bucket air-artifacts 2>/dev/null || aws $E s3api create-bucket --bucket air-artifacts
aws $E s3api put-bucket-cors --bucket air-artifacts --cors-configuration file:///s3/cors.json || echo "warn: CORS not applied"
aws $E s3api put-bucket-lifecycle-configuration --bucket air-artifacts --lifecycle-configuration file:///s3/lifecycle.json || echo "warn: lifecycle not applied"
echo "bucket ready"
