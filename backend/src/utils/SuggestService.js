export function suggestShorterWait({
    currentServiceID,
    currentWaitMin,
    services,
    minWaitTrigger=15,
    minTimeToSave=5,
}) { 
    if(
    !Array.isArray(services) ||
    typeof currentWaitMin !== "number" ||
    currentWaitMin < minWaitTrigger)
    {
        return null;
    }
    let bestOption =null;

    for (const svc of services)
    {
        if (svc.serviceID===currentServiceID)
        {
            continue;
        }
        if(typeof svc.waitMinutes !=="number")
        {
            continue;
        }
        const savedTime=currentWaitMin - svc.waitMinutes;
        if (savedTime >= minTimeToSave)
        {
            if(!bestOption || svc.waitMinutes < bestOption.estimatedWaitMinutes)
            {
                bestOption={
                    serviceID:svc.serviceID,
                    serviceName: svc.serviceName,
                    estimatedWaitMinutes:svc.waitMinutes,
                    savedTimeMin: savedTime,
                    message: `${svc.serviceName} currently has a shorter wait time (~${svc.waitMinutes} minutes vs. ~${currentWaitMin} minutes, saving you ~${savedTime} minutes.)`,
                };
            }
        }
    }
    return bestOption;
}