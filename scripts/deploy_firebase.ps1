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
$project = 'onoff-hy'; $region = 'asia-northeast3'; $url = 'https://onoff-hy.web.app'

if (-not $HostingOnly) {
  Write-Host '[1/3] Cloud Run 배포(API 서버)...'
  # 자동 출퇴근 알림(v4.43): 웹 푸시 발신자(PUSH_SUBJECT), 예약 작업 호출자(JOBS_INVOKER 서비스 계정 OIDC 토큰, 대상 = Cloud Run 주소)
  $jobsSa = "workhub-jobs@$project.iam.gserviceaccount.com"
  $runUrl = gcloud run services describe workhub --project $project --region $region --format 'value(status.url)' 2>$null
  # 스트리밍(v4.52): Firebase Hosting 은 응답을 모아서 보내므로(SSE 버퍼링) my AI 답 스트림은 Cloud Run 주소로 직접. 그 주소에서 받을 화면 출처(CORS)는 우리 도메인만.
  $envs = "PUSH_SUBJECT=$url,JOBS_INVOKER=$jobsSa,CORS_ORIGINS=$url https://$project.firebaseapp.com" + $(if ($runUrl) { ",JOBS_AUDIENCE=$runUrl,STREAM_BASE=$runUrl" } else { '' })
  gcloud run deploy workhub --source . --project $project --region $region --concurrency 250 --update-env-vars $envs --quiet   # 열린 기기마다 실시간 대기 연결(/me/events) 1개
  if ($LASTEXITCODE -ne 0) { Write-Host 'Cloud Run 배포 실패 — 중단'; exit 1 }
  # 업로드 파일 영구 저장소(v4.69): Firebase Storage 기본 버킷 <project>.firebasestorage.app(3년 뒤 자동 삭제)를 /mnt/uploads 로 연결(UPLOAD_DIR).
  # 폴더 구조 [사용자id]/[yymmdd]/[원본이름__문서ID](.확장자|.md). 볼륨·환경값은 배포해도 유지된다. 빠져 있으면 재시작 때 파일이 사라지므로 경고한다.
  $bucket = gcloud run services describe workhub --project $project --region $region --format 'value(spec.template.spec.volumes[0].csi.volumeAttributes.bucketName)' 2>$null
  if ($bucket -ne "$project.firebasestorage.app") { Write-Host "경고: 업로드 저장소(Firebase Storage 버킷 $project.firebasestorage.app)가 Cloud Run 에 연결되어 있지 않습니다. 업로드 파일이 재시작 때 사라집니다." -ForegroundColor Yellow }

  Write-Host '[1b] 예약 작업(Cloud Scheduler, 5분마다 자동 출퇴근 알림 시점 계산)...'
  if (-not $runUrl) { $runUrl = gcloud run services describe workhub --project $project --region $region --format 'value(status.url)' }
  gcloud iam service-accounts describe $jobsSa --project $project *> $null
  if ($LASTEXITCODE -ne 0) { gcloud iam service-accounts create workhub-jobs --display-name 'workhub 예약 작업 호출' --project $project --quiet }
  $jobArgs = @('auto-punch-tick', '--project', $project, '--location', $region, '--schedule', '*/5 * * * *', '--time-zone', 'Asia/Seoul',
    '--uri', "$runUrl/jobs/auto-punch-tick", '--http-method', 'POST', '--oidc-service-account-email', $jobsSa, '--oidc-token-audience', $runUrl, '--attempt-deadline', '60s', '--quiet')
  gcloud scheduler jobs describe auto-punch-tick --project $project --location $region *> $null
  if ($LASTEXITCODE -eq 0) { gcloud scheduler jobs update http @jobArgs } else { gcloud scheduler jobs create http @jobArgs }
  if ($LASTEXITCODE -ne 0) { Write-Host '  예약 작업 설정 실패(서버는 배포됨, 서버 안 5분 스케줄러는 인스턴스가 살아 있을 때만 동작)' }
}
Write-Host '[2/3] Firebase Hosting 배포(화면 파일·CDN)...'
firebase deploy --only hosting --project $project --non-interactive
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
