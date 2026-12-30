namespace WorkoutPlanner.Api.Models;

public class SavePlanRequest
{
    public string? Name { get; set; }
    public string? PlanJson { get; set; }
}

public class UpdatePlanRequest
{
    public string? PlanJson { get; set; }
}
