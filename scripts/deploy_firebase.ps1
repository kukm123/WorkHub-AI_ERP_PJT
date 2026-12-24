# Firebase 테스트 배포(서버 + 화면)를 한 번에.
#   1) Cloud Run(workhub): API 서버. 화면 버전(app_version)도 여기서 계산하므로 먼저 올린다.
#   2) Firebase Hosting: 화면 파일(frontend/)을 CDN 으로 제공하고, 파일이 없는 경로(API)는 Cloud Run 으로 전달.
#      Hosting 은 배포할 때마다 CDN 캐시를 비우므로 오래된 화면이 남지 않는다.
#   3) 확인: 화면 파일은 CDN 저장·브라우저는 매번 확인, API 는 no-store, 서버와 화면의 버전 표시.
# 사용: .\scripts\deploy_firebase.ps1            (workhub 폴더 어디서 실행해도 됨)
#       .\scripts\deploy_firebase.ps1 -HostingOnly   (화면만 바꿨을 때도 서버 버전이 어긋나므로 보통은 둘 다 올린다)
param([switch]$HostingOnly)
# gcloud·firebase 는 진행 메시지를 stderr 로 낸다: PS 5.1 에서 'Stop' 이면 오류로 멈추므로 종료 코드로만 판단
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
# 테스트 배포 주소. 프로젝트 ID 는 이 주소의 호스트 이름 앞부분이다.
$url = 'https://work-aihub.web.app'
$project = ([Uri]$url).Host.Split('.')[0]
$region = 'asia-northeast3'

if (-not $HostingOnly) {
  Write-Host '[1/3] Cloud Run 배포(API 서버)...'
  # 자동 출퇴근 알림(v4.43): 웹 푸시 발신자(PUSH_SUBJECT), 예약 작업 호출자(JOBS_INVOKER 서비스 계정 OIDC 토큰, 대상 = Cloud Run 주소)
  $jobsSa = "workhub-jobs@$project.iam.gserviceaccount.com"
  $runUrl = gcloud run services describe workhub --project $project --region $region --format 'value(status.url)' 2>$null
  # 스트리밍(v4.52): Firebase Hosting 은 응답을 모아서 보내므로(SSE 버퍼링) my AI 답 스트림은 Cloud Run 주소로 직접. 그 주소에서 받을 화면 출처(CORS)는 우리 도메인만.
  # 값에 쉼표가 있어도 안전하도록 구분자는 |. FIREBASE_API_KEY·OWNER_EMAILS 는 있을 때만 갱신(저장소에 넣지 않음).
  $pairs = @(
    "PUSH_SUBJECT=$url",
    "JOBS_INVOKER=$jobsSa",
    "CORS_ORIGINS=$url https://$project.firebaseapp.com",
    'DEPLOY_PROFILE=baas',
    'DEV_MODE=0',
    "FIREBASE_PROJECT_ID=$project",
    "FIREBASE_AUTH_DOMAIN=$project.firebaseapp.com",
    'AUTO_JOBS=1',
    'GEO_CONSENT_REQUIRED=1',
    'UPLOAD_DIR=/mnt/uploads'
  )
  if ($env:FIREBASE_API_KEY) { $pairs += "FIREBASE_API_KEY=$($env:FIREBASE_API_KEY)" }
  if ($env:OWNER_EMAILS) { $pairs += "OWNER_EMAILS=$($env:OWNER_EMAILS)" }
  if ($runUrl) { $pairs += "JOBS_AUDIENCE=$runUrl"; $pairs += "STREAM_BASE=$runUrl" }
  $envs = $pairs -join '|'
  gcloud run deploy workhub --source . --project $project --region $region --execution-environment gen2 --max-instances 1 --memory 512Mi --cpu 1 --concurrency 250 --allow-unauthenticated --set-secrets "AUTH_SECRET=workhub-auth-secret:latest" --update-env-vars "^|^$envs" --quiet
  if ($LASTEXITCODE -ne 0) { Write-Host 'Cloud Run 배포 실패 — 중단'; exit 1 }
  $bucket = gcloud run services describe workhub --project $project --region $region --format 'value(spec.template.spec.volumes[0].csi.volumeAttributes.bucketName)' 2>$null
  if ($bucket -ne "$project.firebasestorage.app") {
    gcloud run services update workhub --project $project --region $region --update-env-vars 'UPLOAD_DIR=/mnt/uploads' --add-volume "name=uploads,type=cloud-storage,bucket=$project.firebasestorage.app" --add-volume-mount 'volume=uploads,mount-path=/mnt/uploads' --quiet
    if ($LASTEXITCODE -ne 0) { Write-Host '업로드 저장소 연결 실패 — 중단'; exit 1 }
  }
  # 업로드 파일 영구 저장소(v4.69): Firebase Storage 기본 버킷 <project>.firebasestorage.app 를 /mnt/uploads 로 연결(UPLOAD_DIR).
  # 폴더 구조 [사용자id]/[yymmdd]/[원본이름__문서ID](.확장자|.md).

  Write-Host '[1b] 예약 작업(Cloud Scheduler, 5분마다: 자동 출퇴근 알림 · 홈택스 매입매출 수집)...'
  if (-not $runUrl) {
    $runUrl = gcloud run services describe workhub --project $project --region $region --format 'value(status.url)'
    if ($runUrl) { gcloud run services update workhub --project $project --region $region --update-env-vars "^|^JOBS_AUDIENCE=$runUrl|STREAM_BASE=$runUrl" --quiet }
  }
  gcloud iam service-accounts describe $jobsSa --project $project *> $null
  if ($LASTEXITCODE -ne 0) { gcloud iam service-accounts create workhub-jobs --display-name 'workhub 예약 작업 호출' --project $project --quiet }
  foreach ($job in 'auto-punch-tick', 'hometax-tick') {
  $jobArgs = @($job, '--project', $project, '--location', $region, '--schedule', '*/5 * * * *', '--time-zone', 'Asia/Seoul',
    '--uri', "$runUrl/jobs/$job", '--http-method', 'POST', '--oidc-service-account-email', $jobsSa, '--oidc-token-audience', $runUrl, '--attempt-deadline', '60s', '--quiet')
  gcloud scheduler jobs describe $job --project $project --location $region *> $null
  if ($LASTEXITCODE -eq 0) { gcloud scheduler jobs update http @jobArgs } else { gcloud scheduler jobs create http @jobArgs }
  if ($LASTEXITCODE -ne 0) { Write-Host '  예약 작업 설정 실패(서버는 배포됨, 서버 안 5분 스케줄러는 인스턴스가 살아 있을 때만 동작)' }
  }
}
Write-Host '[2/3] Firebase Hosting 배포(화면 파일·CDN)...'
firebase deploy --only hosting,firestore:rules,storage --project $project --non-interactive
if ($LASTEXITCODE -ne 0) { Write-Host 'Hosting 배포 실패'; exit 1 }

Write-Host '[3/3] 확인'
try {
  $js = Invoke-WebRequest "$url/js/main.js" -Method Head -UseBasicParsing -ErrorAction Stop
  $api = Invoke-WebRequest "$url/auth/config" -UseBasicParsing -ErrorAction Stop
} catch { Write-Host "  확인 요청 실패: $($_.Exception.Message)"; exit 1 }
$cfg = $api.Content | ConvertFrom-Json
Write-Host ("  화면 파일  Cache-Control={0}  (CDN: {1})" -f $js.Headers['Cache-Control'], $js.Headers['X-Cache'])
Write-Host ("  API        Cache-Control={0}" -f $api.Headers['Cache-Control'])
Write-Host ("  서버 화면 버전 app_version={0}" -f $cfg.app_version)
