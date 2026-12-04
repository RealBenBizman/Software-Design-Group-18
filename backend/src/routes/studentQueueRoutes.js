import express from "express";
import {store} from "../data/store.js";
import { sortByPriority } from "../utils/queueOrder.js";
import { getServiceWaitProfile, predictWait } from "../services/waitPrediction.js";
import { suggestShorterWait } from "../utils/SuggestService.js";
import {recordQueueJoined,recordQueueFinished} from "../services/queueActivity.js";
import {createQueueNotification,notifyAlmostReady} from "../services/notificationService.js";
import { requireAuth, requireRole } from "../middleware/authMiddleware.js";


const router = express.Router();
router.use(requireAuth, requireRole("student"));

 function getService(serviceID)
 {
  return store.services.find((service)=> service.id === serviceID);
 }
 function getQueue(serviceID)
 {
  if(!store.queues[serviceID])
  {
    store.queues[serviceID]=[];
  }return store.queues[serviceID];
 }
 function findUserActiveQueueEntry(userId)
 {
  for(const[svcKey,queue] of Object.entries(store.queues))
  {
    const index = queue.findIndex((entry)=>entry.userId===userId);
    if(index!== -1)
    {
      return{
        serviceID: Number(svcKey),
        queue,
        index,
        entry: queue[index]
      };
    }
  }
return null;
 }
 function buildServiceWaitList()
 {
  return store.services.map((svc)=> {
    const queue=store.queues[svc.id] || [];
    const people=queue.length;
    const profile=getServiceWaitProfile(svc.id);
    const waitMinutes=Math.round(people* (profile?.minutesPerStudent ?? svc.expectedDuration ?? 5));

    return{
      ...svc,
      serviceID:svc.id,
      serviceName:svc.name,
      people,
      waitMinutes,
      minutesPerStudent: profile?.minutesPerStudent ?? svc.expectedDuration,
      waitSampleSize: profile?.sampleSize ?? 0,
      waitSource: profile?.source ?? "default",
    };
  });
 }
 function buildStudentQueuePayload(service,queue,entry,user)
 {
  const index=queue.findIndex((item)=>item.id===entry.id);
  const aheadPeople=Math.max(index,0);
  const position=aheadPeople +1;
  const prediction=predictWait(service.id,position);
  const estWaitMinutes=prediction.estimatedWaitMinutes;
  const fullName=`${user.firstName ?? ''} ${user.lastName ?? ''}`.trim();

  return {
    entryID:entry.id,
    queueID: entry.id,
    userID:user.id,
    userName:fullName || entry.name,
    serviceID:service.id,
    serviceName:service.name,
    priority:entry.priority==="high" ? "High" : "Standard",
    joinedAt: entry.joinedAt ||entry.joined,
    position,
    aheadPeople,
    estWaitMinutes,
    waitPrediction:{
      minutesPerStudent: prediction.minutesPerStudent,
      expectedDuration: prediction.expectedDuration,
      recordedAverage: prediction.recordedAverage,
      sampleSize: prediction.sampleSize,
      source: prediction.source
    },
    queueStatus: entry.status

  };
 }


router.get("/services", async (req,res) =>{
  try{
    const services=buildServiceWaitList()
    return res.json({
      success:true,
      services
    });
  } catch(error){
    console.error("Error getting services:",error);
    return res
    .status(500)
    .json({success: false, message:"Database error getting services."});
  }
});
router.post("/join",(req,res)=>{
  const{serviceID, priority ="Standard"}=req.body;
  const userId=req.user.id;

  if(!Number.isInteger(serviceID) || serviceID <=0){
    return res
    .status(400)
    .json({success:false, message: "Valid serviceID is required."});
  }
  if( priority !=="Standard")
  {
    return res.status(400)
    .json({success: false, message:"Error: Invalid priority value."});
  }

    const service=getService(serviceID);
    
    if(!service)
    {
      return res
      .status(404)
      .json({success:false, message:"Error: Couldn't find service."});
    }
    if (service.open === false)
    {
      return res
      .status(409)
      .json({ success: false, message: "Error: This queue is closed."});
    }
    const existing=findUserActiveQueueEntry(userId);
      if(existing)
      {
        return res.status(409).json({
          success: false,
          message: "You already have an active entry in the queue.",
        });
      }

      try{
        const queue=getQueue(serviceID);
        const fullName=
        `${req.user.firstName ?? ""} ${req.user.lastName ?? ""}`.trim() ||
        req.user.email;
    const joinedAt=new Date().toISOString();
    const newEntry=
    {
      id: store.nextQueueEntryId++,
      userId,
      name: fullName,
      joined: joinedAt,
      joinedAt,
      status: "waiting",
      priority:"normal"
    };
      
    queue.push(newEntry);
    store.queues[serviceID]=sortByPriority(queue);
    if(typeof recordQueueJoined==="function"){
      recordQueueJoined(serviceID, newEntry);
    }
    createQueueNotification(serviceID, newEntry,"joined");
    notifyAlmostReady(serviceID);

    const queueUpdated=store.queues[serviceID];
    const queueData=buildStudentQueuePayload(service,queueUpdated,newEntry,req.user);

    const suggestion=suggestShorterWait({
      currentServiceID: serviceID,
      currentWaitMin: queueData.estWaitMinutes,
      services:buildServiceWaitList()
    });
    return res.status(201).json({
      success:true,
      message:"Successfully joined queue!",
      queueData,
      suggestion,
    });
  } catch (error) {
    console.error("Error joining queue:",error);
    return res.status(500).json({success:false, message: "error with Database joining queue."});
  }
});

router.post("/leave", (req,res)=>{
 
  const {serviceID}=req.body;
const userId=req.user.id;

if (!Number.isInteger(serviceID) || serviceID <=0)
{
  return res.status(400).json({success:false, message: "Error: Could not find service."});
}

  try{ 
    const active=findUserActiveQueueEntry(userId);
    if(!active || active.serviceID !== serviceID)
    {
      return res.status(404).json({success:false,message:"Error: Could not find active queue entry"});
    }
    const [removed]=active.queue.splice(active.index,1);
    recordQueueFinished(serviceID,removed,"left");
    notifyAlmostReady(serviceID);
    return res.json({
      success:true,
      message: "You have left the queue.",
      removed
    });
  } catch (error){
    console.error("Error leaving the queue:",error);
    return res.status(500).json({success:false, message: "Database error leaving the queue."});
  }
});

router.get("/status/:userID",(req,res)=>{
  
  const targetUserID=req.params.userID;

  if (targetUserID !== "me" && targetUserID !== String(req.user.id))
  {return res.status(403).json({success: false, message:"Error: You are not authorized to view this status."});
}

try{ 
  const active= findUserActiveQueueEntry(req.user.id);

  if(!active)
  {
    return res.json({
      success: true,
      inQueue: false,
      message: "You are not in a queue."
    });
  }
const service=getService(active.serviceID);
const status= buildStudentQueuePayload(service,active.queue,active.entry,req.user);

const suggestion= suggestShorterWait({
  currentServiceID:active.serviceID,
  currentWaitMin: status.estWaitMinutes,
  services:buildServiceWaitList()
});

return res.json({
  success: true,
  inQueue:true,
  status,
  suggestion
});
} catch (error){
  console.error("Error retrieving queue status:",error);
  return res
  .status(500)
  .json({success:false,message:"Database error checking status."});
}
});

export default router;
