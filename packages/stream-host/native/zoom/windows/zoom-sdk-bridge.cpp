#ifndef NOMINMAX
#define NOMINMAX
#endif
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#include "zoom-sdk-bridge.h"

#include <zoom_sdk.h>
#include <auth_service_interface.h>
#include <meeting_service_interface.h>
#include <meeting_service_components/meeting_production_studio_ctrl_interface.h>
#include <meeting_service_components/meeting_video_interface.h>

#include <algorithm>
#include <atomic>
#include <limits>
#include <mutex>
#include <string>
#include <utility>

namespace lumastream::zoom {
namespace {

std::wstring toWide(const std::string& value) {
  if (value.empty() || value.size() > static_cast<std::size_t>(std::numeric_limits<int>::max())) return {};
  const int size = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, value.data(),
                                       static_cast<int>(value.size()), nullptr, 0);
  if (size <= 0) return {};
  std::wstring result(static_cast<size_t>(size), L'\0');
  if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, value.data(),
                          static_cast<int>(value.size()), result.data(), size) != size) {
    return {};
  }
  return result;
}

Result sdkError(const char* operation, ZOOMSDK::SDKError error) {
  if (error == ZOOMSDK::SDKERR_SUCCESS) return {true, {}};
  return {false, std::string(operation) + " failed (Zoom SDK error " +
                                 std::to_string(static_cast<int>(error)) + ")"};
}

}  // namespace

class WindowsSdkBridge final : public SdkBridge,
                               private ZOOMSDK::IAuthServiceEvent,
                               private ZOOMSDK::IMeetingServiceEvent,
                               private ZOOMSDK::IMeetingProductionStudioCtrlEvent {
 public:
  ~WindowsSdkBridge() override { stop(); }

  Result initialize(const std::string& publicAppKey, EventHandler onEvent) override {
    const std::wstring appKey = toWide(publicAppKey);
    if (appKey.empty()) return {false, "A valid Zoom Public Client ID is required."};

    {
      std::lock_guard<std::mutex> lock(mutex_);
      if (initialized_) {
        eventHandler_ = std::move(onEvent);
        return {true, {}};
      }
      eventHandler_ = std::move(onEvent);
      appKey_ = appKey;
    }

    ZOOMSDK::InitParam initParam;
    initParam.strWebDomain = L"https://zoom.us";
    initParam.emLanguageID = ZOOMSDK::LANGUAGE_English;
    initParam.enableLogByDefault = false;
    initParam.enableGenerateDump = false;
    auto result = sdkError("Zoom SDK initialization", ZOOMSDK::InitSDK(initParam));
    if (!result.ok) return result;
    sdkInitialized_ = true;

    ZOOMSDK::IAuthService* auth = nullptr;
    result = sdkError("Zoom auth service creation", ZOOMSDK::CreateAuthService(&auth));
    authService_ = auth;
    if (!result.ok || auth == nullptr) {
      stop();
      return result.ok ? Result{false, "Zoom did not create an auth service."} : result;
    }
    result = sdkError("Zoom auth callback registration", authService_->SetEvent(this));
    if (!result.ok) {
      stop();
      return result;
    }

    ZOOMSDK::AuthContext context;
    context.publicAppKey = appKey_.c_str();
    result = sdkError("Zoom public app authentication", authService_->SDKAuth(context));
    if (!result.ok) {
      stop();
      return result;
    }
    initialized_ = true;
    return {true, "Zoom SDK authentication started."};
  }

  Result startMeeting(const std::string& meetingNumber, const std::string& zak,
                      const std::string& zoomUserId, const std::string& displayName) override {
    if (!initialized_ || !authenticated_.load()) {
      return {false, "Zoom SDK authentication has not completed."};
    }
    if (meetingNumber.empty() ||
        !std::all_of(meetingNumber.begin(), meetingNumber.end(),
                     [](char ch) { return ch >= '0' && ch <= '9'; })) {
      return {false, "The Zoom meeting number is invalid."};
    }
    unsigned long long parsedNumber = 0;
    try {
      size_t consumed = 0;
      parsedNumber = std::stoull(meetingNumber, &consumed);
      if (consumed != meetingNumber.size() || parsedNumber == 0) {
        return {false, "The Zoom meeting number is invalid."};
      }
    } catch (...) {
      return {false, "The Zoom meeting number is invalid."};
    }

    std::wstring wideZak = toWide(zak);
    std::wstring wideName = toWide(displayName);
    if (wideZak.empty() || wideName.empty()) {
      return {false, "A Zoom ZAK token and display name are required."};
    }
    // Meeting services are available only after SDK authentication succeeds.
    if (meetingService_ == nullptr) {
      ZOOMSDK::IMeetingService* meeting = nullptr;
      auto result = sdkError("Zoom meeting service creation", ZOOMSDK::CreateMeetingService(&meeting));
      if (!result.ok || meeting == nullptr) {
        if (meeting != nullptr) ZOOMSDK::DestroyMeetingService(meeting);
        return result.ok ? Result{false, "Zoom did not create a meeting service."} : result;
      }
      result = sdkError("Zoom meeting callback registration", meeting->SetEvent(this));
      if (!result.ok) {
        ZOOMSDK::DestroyMeetingService(meeting);
        return result;
      }
      meetingService_ = meeting;
    }
    // The Windows Meeting SDK accepts the ZAK in JoinParam4WithoutLogin::userZAK.
    // Its public join API has no user-ID field; Zoom resolves identity from that ZAK.
    (void)zoomUserId;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      zak_ = std::move(wideZak);
      displayName_ = std::move(wideName);
    }

    ZOOMSDK::JoinParam params;
    params.userType = ZOOMSDK::SDK_UT_WITHOUT_LOGIN;
    auto& user = params.param.withoutloginuserJoin;
    user.meetingNumber = static_cast<std::uint64_t>(parsedNumber);
    user.userName = displayName_.c_str();
    user.userZAK = zak_.c_str();
    user.isVideoOff = true;
    user.isAudioOff = true;
    user.isAudioRawDataStereo = true;
    user.eAudioRawdataSamplingRate = ZOOMSDK::AudioRawdataSamplingRate_48K;

    joinRequested_ = true;
    emit("meeting-connecting", "Joining the scheduled Zoom meeting.");
    auto result = sdkError("Zoom meeting join", meetingService_->Join(params));
    if (!result.ok) joinRequested_ = false;
    return result;
  }

  Result startProductionStudio(unsigned int width, unsigned int height) override {
    if (!inMeeting_.load()) return {false, "Join the Zoom meeting before starting Production Studio."};
    if (width == 0 || height == 0 || (width & 1U) || (height & 1U)) {
      return {false, "Production Studio requires positive, even video dimensions."};
    }
    if (width > static_cast<unsigned int>(std::numeric_limits<int>::max()) ||
        height > static_cast<unsigned int>(std::numeric_limits<int>::max()) ||
        static_cast<std::uint64_t>(width) * height >
            static_cast<std::uint64_t>(std::numeric_limits<int>::max()) * 2U / 3U) {
      return {false, "Video dimensions exceed the Zoom SDK frame limit."};
    }
    if (meetingService_ == nullptr) return {false, "Zoom meeting service is unavailable."};
    auto* controller = meetingService_->GetMeetingProductionStudioController();
    if (controller == nullptr) return {false, "Zoom Production Studio is unavailable in this meeting."};
    if (!controller->IsSupportPSMode()) return {false, "This Zoom meeting does not support Production Studio."};
    if (!controller->CanStartPSMode()) return {false, "The Zoom account must be host or co-host to start Production Studio."};

    auto result = sdkError("Zoom Production Studio callback registration", controller->SetEvent(this));
    if (!result.ok) return result;
    studioController_ = controller;
    width_ = width;
    height_ = height;
    {
      std::lock_guard<std::mutex> lock(senderMutex_);
      studioRequested_ = true;
      productionStarted_ = false;
      sender_ = nullptr;
    }
    ZOOMSDK::PSVideoSourceCapability capability;
    capability.width = width;
    capability.height = height;
    capability.format = ZOOMSDK::FrameDataFormat_I420_FULL;
    emit("production-studio-starting", "Starting Zoom Production Studio.");
    result = sdkError("Zoom Production Studio start", controller->StartPSMode(capability));
    if (!result.ok) {
      std::lock_guard<std::mutex> lock(senderMutex_);
      studioRequested_ = false;
      productionStarted_ = false;
      sender_ = nullptr;
    }
    return result;
  }

  SpotlightStatus spotlightProductionFeed() override {
    if (!inMeeting_.load() || !meetingService_ || !studioController_ || !studioController_->IsPSModeStarted()) {
      return SpotlightStatus::WaitingForVideo;
    }
    const unsigned int id = studioController_->GetPSUserID();
    auto* video = meetingService_->GetMeetingVideoController();
    if (!id || !video) return SpotlightStatus::WaitingForVideo;
    if (auto* list = video->GetSpotlightedUserList()) {
      for (int i = 0; i < list->GetCount(); ++i) {
        if (list->GetItem(i) == id) return SpotlightStatus::Applied;
      }
    }
    ZOOMSDK::SpotlightResult reason = ZOOMSDK::SpotResult_Unknown;
    if (video->CanSpotlight(id, reason) != ZOOMSDK::SDKERR_SUCCESS) return SpotlightStatus::WaitingForVideo;
    switch (reason) {
      case ZOOMSDK::SpotResult_Fail_NotEnoughUsers: return SpotlightStatus::WaitingForParticipants;
      case ZOOMSDK::SpotResult_Fail_NoPrivilegeToSpotlight: return SpotlightStatus::NoPrivilege;
      case ZOOMSDK::SpotResult_Fail_ToMuchSpotlightedUsers: return SpotlightStatus::LimitReached;
      case ZOOMSDK::SpotResult_Fail_UserWithoutVideo:
      case ZOOMSDK::SpotResult_Fail_UserCannotBeSpotlighted: return SpotlightStatus::WaitingForVideo;
      case ZOOMSDK::SpotResult_Success: break;
      default: return SpotlightStatus::Failed;
    }
    return video->SpotlightVideo(id) == ZOOMSDK::SDKERR_SUCCESS ? SpotlightStatus::Applied : SpotlightStatus::Failed;
  }

  Result sendVideoFrame(const std::uint8_t* data, std::size_t length,
                        unsigned int width, unsigned int height) override {
    if (data == nullptr || width == 0 || height == 0 || width != width_ || height != height_ ||
        (width & 1U) || (height & 1U)) {
      return {false, "Zoom video frame does not match the configured I420 dimensions."};
    }
    const std::size_t pixels = static_cast<std::size_t>(width) * height;
    if (pixels > std::numeric_limits<std::size_t>::max() / 3U || length != pixels * 3U / 2U ||
        length > static_cast<std::size_t>(std::numeric_limits<int>::max())) {
      return {false, "Zoom video frame must contain exactly one I420 frame."};
    }
    std::lock_guard<std::mutex> lock(senderMutex_);
    if (sender_ == nullptr || !productionStarted_) return {false, "Zoom Production Studio is not ready to receive video."};
    return sdkError("Zoom video frame send", sender_->sendVideoFrame(
        reinterpret_cast<char*>(const_cast<std::uint8_t*>(data)), static_cast<int>(width),
        static_cast<int>(height), static_cast<int>(length), ZOOMSDK::FrameDataFormat_I420_FULL));
  }

  Result sendAudioFrame(const std::uint8_t* data, std::size_t length,
                        unsigned int sampleRate, unsigned int channels) override {
    if (data == nullptr || length == 0 ||
        (sampleRate != 32000 && sampleRate != 48000) || (channels != 1 && channels != 2) ||
        length % (2U * channels) != 0 ||
        length > std::numeric_limits<unsigned int>::max()) {
      return {false, "Zoom audio must be 16-bit PCM at 32 or 48 kHz with one or two channels."};
    }
    std::lock_guard<std::mutex> lock(senderMutex_);
    if (sender_ == nullptr || !productionStarted_) return {false, "Zoom Production Studio is not ready to receive audio."};
    const auto channel = channels == 1 ? ZOOMSDK::ZoomSDKAudioChannel_Mono
                                       : ZOOMSDK::ZoomSDKAudioChannel_Stereo;
    return sdkError("Zoom audio frame send", sender_->sendAudio(
        reinterpret_cast<char*>(const_cast<std::uint8_t*>(data)),
        static_cast<unsigned int>(length), static_cast<int>(sampleRate), channel));
  }

  void stop() override {
    {
      std::lock_guard<std::mutex> lock(senderMutex_);
      sender_ = nullptr;
      studioRequested_ = false;
      productionStarted_ = false;
    }
    if (meetingService_ != nullptr) {
      if (studioController_ != nullptr) {
        studioController_->SetEvent(nullptr);
        if (studioController_->IsPSModeStarted()) studioController_->StopPSMode();
        studioController_ = nullptr;
      }
      if (meetingService_->GetMeetingStatus() != ZOOMSDK::MEETING_STATUS_IDLE) {
        meetingService_->Leave(ZOOMSDK::LEAVE_MEETING);
      }
      meetingService_->SetEvent(nullptr);
      ZOOMSDK::DestroyMeetingService(meetingService_);
      meetingService_ = nullptr;
    }
    if (authService_ != nullptr) {
      authService_->SetEvent(nullptr);
      ZOOMSDK::DestroyAuthService(authService_);
      authService_ = nullptr;
    }
    if (sdkInitialized_) {
      ZOOMSDK::CleanUPSDK();
      sdkInitialized_ = false;
    }
    initialized_ = false;
    authenticated_ = false;
    inMeeting_ = false;
    joinRequested_ = false;
    width_ = 0;
    height_ = 0;
    appKey_.clear();
    zak_.clear();
    displayName_.clear();
    emit("stopped", "Zoom output stopped.");
  }

 private:
  void emit(const std::string& state, const std::string& message) {
    EventHandler handler;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      handler = eventHandler_;
    }
    if (handler) handler(state, message);
  }

  void onAuthenticationReturn(ZOOMSDK::AuthResult result) override {
    if (result == ZOOMSDK::AUTHRET_SUCCESS) {
      authenticated_ = true;
      emit("authenticated", "Zoom Meeting SDK authenticated.");
    } else {
      authenticated_ = false;
      emit("error", "Zoom Meeting SDK authentication failed (result " +
                        std::to_string(static_cast<int>(result)) + ").");
    }
  }
  void onLoginReturnWithReason(ZOOMSDK::LOGINSTATUS, ZOOMSDK::IAccountInfo*,
                               ZOOMSDK::LoginFailReason) override {}
  void onLogout() override { authenticated_ = false; emit("error", "Zoom SDK session signed out."); }
  void onZoomIdentityExpired() override { authenticated_ = false; emit("error", "Zoom identity expired; reconnect the Zoom account."); }
  void onZoomAuthIdentityExpired() override { emit("error", "Zoom SDK authentication expired; reconnect the Zoom account."); }
  void onNotificationServiceStatus(ZOOMSDK::SDKNotificationServiceStatus,
                                   ZOOMSDK::SDKNotificationServiceError) override {}

  void onMeetingStatusChanged(ZOOMSDK::MeetingStatus status, int result) override {
    switch (status) {
      case ZOOMSDK::MEETING_STATUS_CONNECTING:
      case ZOOMSDK::MEETING_STATUS_WAITINGFORHOST:
      case ZOOMSDK::MEETING_STATUS_IN_WAITING_ROOM:
        emit("meeting-connecting", "Connecting to Zoom meeting.");
        break;
      case ZOOMSDK::MEETING_STATUS_INMEETING:
        inMeeting_ = true;
        emit("meeting", "Joined Zoom meeting.");
        break;
      case ZOOMSDK::MEETING_STATUS_FAILED:
        inMeeting_ = false;
        joinRequested_ = false;
        emit("error", "Could not join Zoom meeting (result " + std::to_string(result) + ").");
        break;
      case ZOOMSDK::MEETING_STATUS_ENDED:
      case ZOOMSDK::MEETING_STATUS_IDLE:
        inMeeting_ = false;
        {
          std::lock_guard<std::mutex> lock(senderMutex_);
          sender_ = nullptr;
          studioRequested_ = false;
          productionStarted_ = false;
        }
        if (joinRequested_.exchange(false)) emit("meeting-ended", "Zoom meeting ended.");
        break;
      default:
        break;
    }
  }
  void onMeetingStatisticsWarningNotification(ZOOMSDK::StatisticsWarningType) override {}
  void onMeetingParameterNotification(const ZOOMSDK::MeetingParameter*) override {}
  void onSuspendParticipantsActivities() override {}
  void onAICompanionActiveChangeNotice(bool) override {}
  void onMeetingTopicChanged(const zchar_t*) override {}
  void onMeetingFullToWatchLiveStream(const zchar_t*) override {
    emit("error", "Zoom meeting is full; this sender cannot join the live stream.");
  }
  void onUserNetworkStatusChanged(ZOOMSDK::MeetingComponentType, ZOOMSDK::ConnectionQuality,
                                  unsigned int, bool) override {}
  void onAppSignalPanelUpdated(ZOOMSDK::IMeetingAppSignalHandler*) override {}

  void onStartPSModeResult(bool success) override {
    bool ready = false;
    {
      std::lock_guard<std::mutex> lock(senderMutex_);
      if (!studioRequested_) return;
      productionStarted_ = success;
      ready = success && sender_ != nullptr;
      if (!success) {
        sender_ = nullptr;
        studioRequested_ = false;
      }
    }
    if (!success) emit("error", "Zoom could not start Production Studio.");
    else if (ready) emit("production-studio", "Zoom Production Studio is sending media.");
  }
  void onStartSend(ZOOMSDK::IZoomSDKPSSender* sender) override {
    bool ready = false;
    {
      std::lock_guard<std::mutex> lock(senderMutex_);
      if (!studioRequested_) return;
      sender_ = sender;
      ready = sender_ != nullptr && productionStarted_;
    }
    if (!sender) emit("error", "Zoom Production Studio sender is unavailable.");
    else if (ready) emit("production-studio", "Zoom Production Studio is sending media.");
  }
  void onStopSend() override {
    {
      std::lock_guard<std::mutex> lock(senderMutex_);
      if (!studioRequested_) return;
      sender_ = nullptr;
      studioRequested_ = false;
      productionStarted_ = false;
    }
    emit("production-studio-stopped", "Zoom Production Studio stopped sending.");
  }
  void onPSUserStatusChanged(unsigned int, bool) override {}

  std::mutex mutex_;
  std::mutex senderMutex_;
  EventHandler eventHandler_;
  ZOOMSDK::IAuthService* authService_ = nullptr;
  ZOOMSDK::IMeetingService* meetingService_ = nullptr;
  ZOOMSDK::IMeetingProductionStudioController* studioController_ = nullptr;
  ZOOMSDK::IZoomSDKPSSender* sender_ = nullptr;  // Borrowed; valid only between SDK start/stop callbacks.
  std::wstring appKey_;
  std::wstring zak_;
  std::wstring displayName_;
  bool studioRequested_ = false;
  bool productionStarted_ = false;
  unsigned int width_ = 0;
  unsigned int height_ = 0;
  std::atomic<bool> authenticated_{false};
  std::atomic<bool> inMeeting_{false};
  std::atomic<bool> joinRequested_{false};
  std::atomic<bool> initialized_{false};
  bool sdkInitialized_ = false;
};

SdkBridge* createPlatformSdkBridge() { return new WindowsSdkBridge(); }
void destroyPlatformSdkBridge(SdkBridge* bridge) { delete bridge; }

}  // namespace lumastream::zoom
