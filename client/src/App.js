import React, { useState, useRef, useEffect } from 'react';
import { Video, Mic, MicOff, VideoOff, LogOut, Users, Moon, Sun, Settings } from 'lucide-react';
import io from 'socket.io-client';

export default function VideoChat() {
  const [joined, setJoined] = useState(false);
  const [username, setUsername] = useState('');
  const [roomId, setRoomId] = useState('');
  const [videoEnabled, setVideoEnabled] = useState(true);
  const [audioEnabled, setAudioEnabled] = useState(true);
  const [peers, setPeers] = useState({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [darkMode, setDarkMode] = useState(() => {
    // Check system preference or saved preference
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('darkMode');
      return saved ? JSON.parse(saved) : window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    return false;
  });
  const [showSettings, setShowSettings] = useState(false);

  const socketRef = useRef(null);
  const localStreamRef = useRef(null);
  const localVideoRef = useRef(null);
  const peerConnectionsRef = useRef({});
  const remoteStreamsRef = useRef({});

  const configuration = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' }
    ]
  };

  // Apply dark mode class to document
  useEffect(() => {
    if (darkMode) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    localStorage.setItem('darkMode', JSON.stringify(darkMode));
  }, [darkMode]);

  useEffect(() => {
    return () => {
      leaveRoom();
    };
  }, []);

  useEffect(() => {
    if (localStreamRef.current && localVideoRef.current && joined) {
      localVideoRef.current.srcObject = localStreamRef.current;
    }
  }, [joined]);

  const joinRoom = async () => {
    if (!username.trim() || !roomId.trim()) {
      setError('Please enter both name and room ID');
      return;
    }

    setLoading(true);
    setError('');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 }
        },
        audio: true
      });

      localStreamRef.current = stream;
      
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }

      socketRef.current = io('http://localhost:3001');

      socketRef.current.on('connect', () => {
        console.log('✅ Connected to server with ID:', socketRef.current.id);
        socketRef.current.emit('join-room', { roomId, username });
      });

      // Existing users in the room when you join
      socketRef.current.on('existing-users', (existingUsers) => {
        console.log('👥 Existing users in room:', existingUsers);
        existingUsers.forEach(({ userId, username: peerUsername }) => {
          setPeers(prev => ({ ...prev, [userId]: peerUsername }));
          setTimeout(() => {
            console.log('📤 Creating offer for existing user:', peerUsername);
            createOffer(userId);
          }, 500);
        });
      });

      // New user joins after you
      socketRef.current.on('user-joined', ({ userId, username: peerUsername }) => {
        console.log('👤 New user joined:', peerUsername, userId);
        setPeers(prev => ({ ...prev, [userId]: peerUsername }));
      });

      socketRef.current.on('user-left', ({ userId }) => {
        console.log('👋 User left:', userId);
        if (peerConnectionsRef.current[userId]) {
          peerConnectionsRef.current[userId].close();
          delete peerConnectionsRef.current[userId];
          delete remoteStreamsRef.current[userId];
        }
        setPeers(prev => {
          const newPeers = { ...prev };
          delete newPeers[userId];
          return newPeers;
        });
      });

      socketRef.current.on('offer', async ({ offer, from }) => {
        console.log('📥 Received offer from:', from);
        await handleOffer(offer, from);
      });

      socketRef.current.on('answer', async ({ answer, from }) => {
        console.log('📥 Received answer from:', from);
        await handleAnswer(answer, from);
      });

      socketRef.current.on('ice-candidate', async ({ candidate, from }) => {
        await handleIceCandidate(candidate, from);
      });

      socketRef.current.on('connect_error', (error) => {
        console.error('❌ Connection error:', error);
        setError('Failed to connect to server. Make sure it is running.');
      });

      setJoined(true);
      setLoading(false);
      setError('');
    } catch (err) {
      console.error('❌ Error accessing media devices:', err);
      setError('Could not access camera/microphone. Please check permissions.');
      setLoading(false);
    }
  };

  const createPeerConnection = (peerId) => {
    if (peerConnectionsRef.current[peerId]) {
      console.log('♻️ Reusing existing peer connection for:', peerId);
      return peerConnectionsRef.current[peerId];
    }

    console.log('🔗 Creating new peer connection for:', peerId);
    const peerConnection = new RTCPeerConnection(configuration);
    peerConnectionsRef.current[peerId] = peerConnection;

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(track => {
        console.log('➕ Adding track to peer connection:', track.kind);
        peerConnection.addTrack(track, localStreamRef.current);
      });
    }

    peerConnection.ontrack = (event) => {
      console.log('🎥 Received remote track from:', peerId, event.track.kind);
      if (event.streams && event.streams[0]) {
        remoteStreamsRef.current[peerId] = event.streams[0];
        setPeers(prev => ({ ...prev }));
      }
    };

    peerConnection.onicecandidate = (event) => {
      if (event.candidate && socketRef.current) {
        socketRef.current.emit('ice-candidate', {
          candidate: event.candidate,
          to: peerId
        });
      }
    };

    peerConnection.onconnectionstatechange = () => {
      console.log('🔌 Connection state for', peerId, ':', peerConnection.connectionState);
      if (peerConnection.connectionState === 'failed') {
        console.log('⚠️ Connection failed, attempting to restart...');
        peerConnection.restartIce();
      }
    };

    peerConnection.oniceconnectionstatechange = () => {
      console.log('🧊 ICE state for', peerId, ':', peerConnection.iceConnectionState);
    };

    return peerConnection;
  };

  const createOffer = async (peerId) => {
    try {
      console.log('📤 Creating offer for:', peerId);
      const peerConnection = createPeerConnection(peerId);
      
      const offer = await peerConnection.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: true
      });
      
      await peerConnection.setLocalDescription(offer);

      socketRef.current.emit('offer', {
        offer,
        to: peerId
      });
      console.log('✅ Offer sent to:', peerId);
    } catch (err) {
      console.error('❌ Error creating offer:', err);
    }
  };

  const handleOffer = async (offer, from) => {
    try {
      console.log('📥 Handling offer from:', from);
      const peerConnection = createPeerConnection(from);
      
      await peerConnection.setRemoteDescription(new RTCSessionDescription(offer));
      
      const answer = await peerConnection.createAnswer();
      await peerConnection.setLocalDescription(answer);

      socketRef.current.emit('answer', {
        answer,
        to: from
      });
      console.log('✅ Answer sent to:', from);
    } catch (err) {
      console.error('❌ Error handling offer:', err);
    }
  };

  const handleAnswer = async (answer, from) => {
    try {
      console.log('📥 Handling answer from:', from);
      const peerConnection = peerConnectionsRef.current[from];
      if (peerConnection) {
        if (peerConnection.signalingState === 'have-local-offer') {
          await peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
          console.log('✅ Remote description set for:', from);
        } else {
          console.warn('⚠️ Unexpected signaling state:', peerConnection.signalingState);
        }
      } else {
        console.warn('⚠️ No peer connection found for:', from);
      }
    } catch (err) {
      console.error('❌ Error handling answer:', err);
    }
  };

  const handleIceCandidate = async (candidate, from) => {
    try {
      const peerConnection = peerConnectionsRef.current[from];
      if (peerConnection && peerConnection.remoteDescription) {
        await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
      } else {
        console.log('⏳ Queuing ICE candidate for:', from);
      }
    } catch (err) {
      console.error('❌ Error handling ICE candidate:', err);
    }
  };

  const toggleVideo = () => {
    if (localStreamRef.current) {
      const videoTrack = localStreamRef.current.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.enabled = !videoTrack.enabled;
        setVideoEnabled(videoTrack.enabled);
      }
    }
  };

  const toggleAudio = () => {
    if (localStreamRef.current) {
      const audioTrack = localStreamRef.current.getAudioTracks()[0];
      if (audioTrack) {
        audioTrack.enabled = !audioTrack.enabled;
        setAudioEnabled(audioTrack.enabled);
      }
    }
  };

  const toggleDarkMode = () => {
    setDarkMode(!darkMode);
  };

  const leaveRoom = () => {
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(track => track.stop());
      localStreamRef.current = null;
    }

    Object.values(peerConnectionsRef.current).forEach(pc => pc.close());
    peerConnectionsRef.current = {};
    remoteStreamsRef.current = {};

    if (socketRef.current) {
      socketRef.current.disconnect();
      socketRef.current = null;
    }

    setJoined(false);
    setPeers({});
  };

  if (!joined) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-indigo-500 via-purple-500 to-pink-500 dark:from-gray-900 dark:via-gray-800 dark:to-gray-900 flex items-center justify-center p-4 transition-colors duration-300">
        <div className="bg-white dark:bg-gray-800 rounded-3xl shadow-2xl p-8 w-full max-w-md border border-white/20 backdrop-blur-sm transition-all duration-300 hover:shadow-3xl">
          {/* Theme Toggle */}
          <div className="flex justify-between items-center mb-6">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-gradient-to-r from-indigo-500 to-purple-600 rounded-xl">
                <Video className="w-6 h-6 text-white" />
              </div>
              <h1 className="text-2xl font-bold bg-gradient-to-r from-indigo-600 to-purple-600 bg-clip-text text-transparent dark:from-indigo-400 dark:to-purple-400">
                VideoChat Pro
              </h1>
            </div>
            <button
              onClick={toggleDarkMode}
              className="p-2 rounded-full bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors"
            >
              {darkMode ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
            </button>
          </div>

          {error && (
            <div className="bg-red-100 dark:bg-red-900/30 border border-red-400 dark:border-red-600 text-red-700 dark:text-red-300 px-4 py-3 rounded-xl mb-4 text-sm backdrop-blur-sm">
              {error}
            </div>
          )}

          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                Your Name
              </label>
              <input
                type="text"
                placeholder="Enter your name"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                onKeyPress={(e) => e.key === 'Enter' && joinRoom()}
                className="w-full px-4 py-3 bg-gray-50 dark:bg-gray-700 border-2 border-gray-200 dark:border-gray-600 rounded-xl focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200 dark:focus:ring-indigo-500/30 focus:outline-none transition text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400"
                disabled={loading}
              />
            </div>
            
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                Room ID
              </label>
              <input
                type="text"
                placeholder="Enter room ID"
                value={roomId}
                onChange={(e) => setRoomId(e.target.value)}
                onKeyPress={(e) => e.key === 'Enter' && joinRoom()}
                className="w-full px-4 py-3 bg-gray-50 dark:bg-gray-700 border-2 border-gray-200 dark:border-gray-600 rounded-xl focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200 dark:focus:ring-indigo-500/30 focus:outline-none transition text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400"
                disabled={loading}
              />
            </div>
            
            <button
              onClick={joinRoom}
              disabled={loading}
              className="w-full bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white py-3 rounded-xl font-semibold shadow-lg transform hover:-translate-y-0.5 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed disabled:transform-none"
            >
              {loading ? (
                <div className="flex items-center justify-center gap-2">
                  <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  Connecting...
                </div>
              ) : (
                'Join Room'
              )}
            </button>
          </div>

          <div className="mt-6 p-4 bg-gray-50 dark:bg-gray-700/50 rounded-xl border border-gray-200 dark:border-gray-600">
            <p className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
              ⚙️ Setup Instructions:
            </p>
            <div className="text-xs text-gray-600 dark:text-gray-400 space-y-1">
              <p>1. Start server: <code className="bg-gray-200 dark:bg-gray-600 px-2 py-1 rounded">cd server && npm start</code></p>
              <p>2. Server must run on <strong>localhost:3001</strong></p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-50 to-gray-100 dark:from-gray-900 dark:via-gray-800 dark:to-gray-900 p-4 transition-colors duration-300">
      <div className="max-w-7xl mx-auto">
        {/* Header */}
        <div className="bg-white/80 dark:bg-gray-800/80 backdrop-blur-lg rounded-2xl p-4 mb-6 border border-white/20 dark:border-gray-700/50 shadow-lg">
          <div className="flex items-center justify-between flex-wrap gap-4">
            <div className="flex items-center gap-4">
              <div className="p-2 bg-gradient-to-r from-indigo-500 to-purple-600 rounded-xl">
                <Video className="w-6 h-6 text-white" />
              </div>
              <div>
                <h2 className="text-xl font-bold text-gray-800 dark:text-white">
                  Room: <span className="text-indigo-600 dark:text-indigo-400">{roomId}</span>
                </h2>
                <p className="text-sm text-gray-600 dark:text-gray-400 flex items-center gap-2">
                  <Users className="w-4 h-4" />
                  {Object.keys(peers).length + 1} participant(s)
                </p>
              </div>
            </div>
            
            <div className="flex items-center gap-3">
              <div className="text-xs text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-gray-700 px-3 py-2 rounded-lg">
                💡 Open Console (F12) for logs
              </div>
              
              <button
                onClick={toggleDarkMode}
                className="p-2 rounded-xl bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors"
              >
                {darkMode ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
              </button>
              
              <button
                onClick={() => setShowSettings(!showSettings)}
                className="p-2 rounded-xl bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors"
              >
                <Settings className="w-5 h-5" />
              </button>
            </div>
          </div>
          
          {/* Settings Panel */}
          {showSettings && (
            <div className="mt-4 p-4 bg-gray-50 dark:bg-gray-700/50 rounded-xl border border-gray-200 dark:border-gray-600">
              <h3 className="font-semibold text-gray-800 dark:text-white mb-3">Connection Settings</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                <div>
                  <p className="text-gray-600 dark:text-gray-400">Your ID: <code className="bg-gray-200 dark:bg-gray-600 px-2 py-1 rounded">{socketRef.current?.id}</code></p>
                </div>
                <div>
                  <p className="text-gray-600 dark:text-gray-400">Active connections: <strong>{Object.keys(peerConnectionsRef.current).length}</strong></p>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Video Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 mb-6">
          {/* Local Video */}
          <div className="relative bg-black rounded-2xl overflow-hidden aspect-video shadow-2xl border-2 border-green-400 group">
            <video
              ref={localVideoRef}
              autoPlay
              muted
              playsInline
              className="w-full h-full object-cover"
            />
            <div className="absolute top-3 right-3 bg-green-500 text-white px-3 py-1 rounded-full text-xs font-bold shadow-lg">
              LIVE
            </div>
            <div className="absolute bottom-3 left-3 bg-black/70 text-white px-4 py-2 rounded-full text-sm font-medium backdrop-blur-sm">
              You ({username})
            </div>
            {!videoEnabled && (
              <div className="absolute inset-0 bg-gray-900 flex items-center justify-center">
                <VideoOff className="w-16 h-16 text-white/60" />
              </div>
            )}
            
            {/* Hover overlay */}
            <div className="absolute inset-0 bg-gradient-to-t from-black/50 to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex items-end justify-center pb-4">
              <div className="flex gap-2">
                <div className={`px-3 py-2 rounded-full text-xs font-medium ${
                  videoEnabled ? 'bg-green-500 text-white' : 'bg-red-500 text-white'
                }`}>
                  Video {videoEnabled ? 'On' : 'Off'}
                </div>
                <div className={`px-3 py-2 rounded-full text-xs font-medium ${
                  audioEnabled ? 'bg-blue-500 text-white' : 'bg-red-500 text-white'
                }`}>
                  Audio {audioEnabled ? 'On' : 'Off'}
                </div>
              </div>
            </div>
          </div>

          {/* Remote Videos */}
          {Object.entries(peers).map(([peerId, peerUsername]) => (
            <RemoteVideo
              key={peerId}
              peerId={peerId}
              username={peerUsername}
              stream={remoteStreamsRef.current[peerId]}
              darkMode={darkMode}
            />
          ))}
        </div>

        {/* Controls */}
        <div className="flex justify-center gap-4 flex-wrap">
          <button
            onClick={toggleVideo}
            className={`flex items-center gap-3 px-8 py-4 rounded-2xl font-semibold transition-all duration-200 shadow-lg ${
              videoEnabled
                ? 'bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-600 hover:to-emerald-700 text-white'
                : 'bg-gradient-to-r from-red-500 to-red-600 hover:from-red-600 hover:to-red-700 text-white'
            } transform hover:-translate-y-1 active:translate-y-0`}
          >
            {videoEnabled ? <Video className="w-5 h-5" /> : <VideoOff className="w-5 h-5" />}
            {videoEnabled ? 'Video On' : 'Video Off'}
          </button>

          <button
            onClick={toggleAudio}
            className={`flex items-center gap-3 px-8 py-4 rounded-2xl font-semibold transition-all duration-200 shadow-lg ${
              audioEnabled
                ? 'bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700 text-white'
                : 'bg-gradient-to-r from-red-500 to-red-600 hover:from-red-600 hover:to-red-700 text-white'
            } transform hover:-translate-y-1 active:translate-y-0`}
          >
            {audioEnabled ? <Mic className="w-5 h-5" /> : <MicOff className="w-5 h-5" />}
            {audioEnabled ? 'Audio On' : 'Audio Off'}
          </button>

          <button
            onClick={leaveRoom}
            className="flex items-center gap-3 px-8 py-4 bg-gradient-to-r from-red-500 to-red-600 hover:from-red-600 hover:to-red-700 text-white rounded-2xl font-semibold transition-all duration-200 shadow-lg transform hover:-translate-y-1 active:translate-y-0"
          >
            <LogOut className="w-5 h-5" />
            Leave Room
          </button>
        </div>
      </div>
    </div>
  );
}

function RemoteVideo({ peerId, username, stream, darkMode }) {
  const videoRef = useRef(null);

  useEffect(() => {
    if (videoRef.current && stream) {
      videoRef.current.srcObject = stream;
      console.log('✅ Remote video stream set for:', username);
    }
  }, [stream, username]);

  return (
    <div className="relative bg-black rounded-2xl overflow-hidden aspect-video shadow-2xl border-2 border-blue-400 group">
      {stream ? (
        <>
          <video
            ref={videoRef}
            autoPlay
            playsInline
            className="w-full h-full object-cover"
          />
          <div className="absolute top-3 right-3 bg-blue-500 text-white px-3 py-1 rounded-full text-xs font-bold shadow-lg">
            LIVE
          </div>
          <div className="absolute bottom-3 left-3 bg-black/70 text-white px-4 py-2 rounded-full text-sm font-medium backdrop-blur-sm">
            {username}
          </div>
          
          {/* Hover overlay */}
          <div className="absolute inset-0 bg-gradient-to-t from-black/50 to-transparent opacity-0 group-hover:opacity-100 transition-opacity" />
        </>
      ) : (
        <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-gray-800 to-gray-900">
          <div className="text-center text-white p-6">
            <div className="relative mb-4">
              <Users className="w-16 h-16 mx-auto mb-2 opacity-60" />
              <div className="absolute inset-0 flex items-center justify-center">
                <div className="flex gap-1">
                  <div className="w-1 h-4 bg-white rounded-full animate-wave" style={{animationDelay: '0s'}}></div>
                  <div className="w-1 h-4 bg-white rounded-full animate-wave" style={{animationDelay: '0.1s'}}></div>
                  <div className="w-1 h-4 bg-white rounded-full animate-wave" style={{animationDelay: '0.2s'}}></div>
                </div>
              </div>
            </div>
            <p className="font-medium text-lg mb-1">{username}</p>
            <p className="text-sm opacity-75">Connecting...</p>
          </div>
        </div>
      )}
    </div>
  );
} 